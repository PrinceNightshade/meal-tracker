// gdm-ui.js — GDM mode views: the Daily blood-sugar strip, pieces of the reading
// sheet, the at-log note, the Trends "foods & blood sugar" card, and the
// care-team report. DOM builders only; app.js owns state, sheets and saving.
import { el, capitalize } from './ui.js';
import * as glu from './glucose.js';

const SHORT = { fasting: 'Fasting', breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack' };

export const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP]M)/i, (_, m) => ' ' + m.toLowerCase());
export const fmtDate = (ts) => new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
const fmtDateKey = (key) => fmtDate(new Date(`${key}T12:00:00`).getTime());
const fmtAfter = (min) => (min == null ? '' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} hr${min % 60 ? ` ${min % 60} min` : ''}`);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

const STATUS_CLASS = { low: ' is-low', high: ' is-high', off: ' is-off', good: '' };

// Why some readings aren't in the in-range share, or '' when all are.
function offTimeNote(summary, targets) {
  const n = summary ? summary.offTime : 0;
  if (!n) return '';
  return `${n} after-meal ${n === 1 ? 'reading was' : 'readings were'} under target but not taken near the ${targets.window}-hour test time, so ${n === 1 ? 'it isn\u2019t' : 'they aren\u2019t'} counted as in range. The after-meal average uses on-time tests only.`;
}

// The "act on this" card for a low or very high reading, or null.
export function renderGuidance(reading) {
  const g = glu.guidanceFor(reading);
  if (!g) return null;
  return el('div', { className: `bs-alert${g.level === 'urgent' ? ' is-urgent' : ''}`, role: 'alert' }, [
    el('p', { className: 'bs-alert__hed', textContent: g.headline }),
    el('p', { className: 'bs-alert__body', textContent: g.body }),
  ]);
}

// ── Daily: blood sugar strip ──
// readings = this day's readings; onOpen(reading) edits one; onAdd() adds.
// `showGuidance` (today only) keeps the advice for the latest reading on screen
// after the sheet closes, when that reading was low or very high.
export function renderGlucoseStrip(readings, targets, { onAdd, onOpen, showGuidance = false }) {
  const latest = readings.length ? readings.reduce((a, b) => (b.ts >= a.ts ? b : a)) : null;
  const guidance = showGuidance && latest ? renderGuidance(latest) : null;
  const chips = readings.map(r => {
    return el('button', {
      className: `bs-chip${STATUS_CLASS[glu.statusOf(r, targets)]}`,
      type: 'button',
      onClick: () => onOpen(r),
    }, [
      el('b', { textContent: String(r.value) }),
      el('span', { textContent: `${glu.isLow(r) ? 'Low \u00B7 ' : ''}${SHORT[r.type] || r.type} · ${r.offTime ? `${fmtAfter(r.minutesAfter)} after` : fmtTime(r.ts)}` }),
    ]);
  });
  const add = el('button', { className: 'bs-add', type: 'button', onClick: onAdd }, [
    el('span', { className: 'bs-add__plus', textContent: '+' }),
    document.createTextNode(' Reading'),
  ]);
  return el('div', { className: 'bs-strip', 'data-usage-section': 'blood-sugar' }, [
    el('div', { className: 'bs-strip__head' }, [
      el('span', { className: 'bs-strip__eyebrow', textContent: 'BLOOD SUGAR' }),
      el('span', { className: 'bs-strip__targets', textContent: `fasting <${targets.fasting} · after <${targets.postMeal}` }),
    ]),
    el('div', { className: 'bs-strip__row' }, [
      ...(chips.length ? chips : [el('span', { className: 'bs-strip__empty', textContent: 'No readings yet' })]),
      add,
    ]),
    ...(guidance ? [guidance] : []),
  ]);
}

// Shown on today until she enters a carb number or hides it. Budgets have no
// default, so this says what to ask for and where to put it.
export function renderCarbSetupNote({ onEnter, onHide }) {
  return el('div', { className: 'bs-strip carb-setup', 'data-usage-section': 'carb-setup' }, [
    el('p', { className: 'carb-setup__hed', textContent: 'Add your carb numbers' }),
    el('p', { className: 'carb-setup__body', textContent: 'Ask your care team how many grams of carbs to have at each meal and for snacks, then enter them here. Until then, meals show carbs without a budget.' }),
    el('div', { className: 'carb-setup__actions' }, [
      el('button', { className: 'carb-setup__hide', type: 'button', textContent: 'Hide this', onClick: onHide }),
      el('button', { className: 'bs-add', type: 'button', textContent: 'Enter numbers', onClick: onEnter }),
    ]),
  ]);
}

// ── Reading sheet pieces ──

// `timed` (from glucose.timeReading) says when it was taken: off her test time it can
// be above the target, but never "in range".
export function targetLine(value, type, targets, timed = {}) {
  if (!(value > 0)) return el('p', { className: 'bs-target', textContent: '\u00A0' });
  const target = type === 'fasting' ? targets.fasting : targets.postMeal;
  const label = type === 'fasting' ? 'fasting target' : `${targets.window}-hour target`;
  const guidance = renderGuidance({ value, type });
  if (guidance) return guidance;
  if (timed.offTime) {
    const high = glu.isHigh({ value, type, offTime: timed.offTime }, targets);
    const when = `Taken ${fmtAfter(timed.minutesAfter)} after eating`;
    return el('p', {
      className: `bs-target${high ? ' is-high' : ''}`,
      textContent: high ? `${when} and ${timed.offTime === 'late' ? 'still' : 'already'} above your ${label} of ${target}.`
        : `${when}. Your target of ${target} is for ${targets.window} hour${targets.window === 2 ? 's' : ''} after.`,
    });
  }
  const inRange = glu.isInRange({ value, type }, targets);
  return el('p', {
    className: `bs-target ${inRange ? 'is-good' : 'is-high'}`,
    textContent: inRange ? `In range \u2014 under your ${label} of ${target}.`
      : value === target ? `At your ${label} of ${target} \u2014 counts as above.` : `Above your ${label} of ${target} by ${value - target}.`,
  });
}

// The meal this reading counts toward. `pair` from glucose.pairReading (null when
// it doesn't pair), `mealFoods` that meal's foods, `photo` = eaten time came from
// a meal photo. Empty meal → prompt to log it (photo or search).
export function pairedMealCard({ type, pair, mealType, mealFoods, readingTs, onSearch, onPhoto }) {
  if (type === 'fasting') {
    return el('div', { className: 'bs-pair bs-pair--quiet' }, [
      el('p', { className: 'bs-pair__note', textContent: 'Fasting readings are tracked on their own, not tied to a meal.' }),
    ]);
  }
  const mealLabel = mealType === 'snacks' ? 'snack' : mealType;
  if (!mealFoods.length) {
    return el('div', { className: 'bs-pair bs-pair--empty' }, [
      el('p', { className: 'bs-pair__eyebrow', textContent: `NOTHING LOGGED FOR ${mealLabel.toUpperCase()}` }),
      el('p', { className: 'bs-pair__hed', textContent: `What did you have for ${mealLabel}?` }),
      el('p', { className: 'bs-pair__note', textContent: 'Log it so this reading counts toward the patterns in your foods.' }),
      el('div', { className: 'bs-pair__actions' }, [
        el('button', { className: 'btn-secondary', type: 'button', textContent: 'Pick a photo', onClick: onPhoto }),
        el('button', { className: 'btn-secondary', type: 'button', textContent: 'Search foods', onClick: onSearch }),
      ]),
    ]);
  }
  if (!pair) {
    const eaten = glu.mealTime(mealFoods);
    const why = eaten && readingTs < eaten
      ? `This reading is before ${mealLabel} was eaten (${fmtTime(eaten)}).`
      : eaten && readingTs - eaten < 20 * 60000 ? `This reading is less than 20 minutes after ${mealLabel} (${fmtTime(eaten)}).`
      : eaten ? `${capitalize(mealLabel)} was eaten at ${fmtTime(eaten)} \u2014 more than 4 hours before this reading.` : '';
    return el('div', { className: 'bs-pair bs-pair--quiet' }, [
      el('p', { className: 'bs-pair__note', textContent: `${why} It's saved, but won't count toward your ${mealLabel} foods.` }),
    ]);
  }
  const fromPhoto = mealFoods.some(f => f.eatenAt === pair.eatenAt && f.via === 'ai-photo');
  const when = pair.eatenAt
    ? `Eaten at ${fmtTime(pair.eatenAt)}${fromPhoto ? ' \u2014 from your meal photo' : ''}`
    : 'Same day \u2014 no meal time logged';
  const rows = pair.foods.filter(f => f.carbs > 0).slice(0, 5).map(f => el('div', { className: 'bs-share' }, [
    el('span', { className: 'bs-share__name', textContent: f.name }),
    el('span', { className: 'bs-share__bar' }, [el('i', { style: `width:${Math.max(4, Math.round(f.share * 100))}%` })]),
    el('span', { className: 'bs-share__val', textContent: `${Math.round(f.carbs)}g` }),
  ]));
  const lead = glu.creditedFoods(pair);
  const credit = !pair.onTime
    ? `Saved, but not counted toward your foods: ${pair.minutesAfter == null ? 'this meal has no time' : 'it wasn\u2019t taken near your test time'}.`
    : !lead.length
    ? 'No carbs logged for this meal, so it isn\u2019t counted toward any food.'
    : lead.length === 1
      ? `Counts mostly toward ${lead[0].name.toLowerCase()} \u2014 it carried ${pct(lead[0].carbs, pair.totalCarbs)}% of the carbs.`
      : `Counts toward ${lead.map(f => f.name.toLowerCase()).join(' and ')} \u2014 together they carried ${pct(lead.reduce((s, f) => s + f.carbs, 0), pair.totalCarbs)}% of the carbs.`;
  return el('div', { className: 'bs-pair' }, [
    el('div', { className: 'bs-pair__top' }, [
      el('span', { className: 'bs-pair__eyebrow', textContent: `PAIRED WITH ${mealLabel.toUpperCase()}` }),
      ...(pair.minutesAfter != null ? [el('span', { className: 'bs-pair__after', textContent: `${fmtAfter(pair.minutesAfter)} later` })] : []),
    ]),
    el('p', { className: 'bs-pair__note', textContent: when }),
    ...rows,
    el('p', { className: 'bs-pair__credit', textContent: credit }),
  ]);
}

// ── Serving picker note ──
// insight from glucose.insightFor. Patterns only: no button, no instruction.
export function renderGlucoseNote(insight, mealType) {
  const mealLabel = mealType === 'snacks' ? 'snacks' : `${mealType}s`;
  const { rec } = insight;
  if (insight.kind === 'learning') {
    return el('div', { className: 'bs-note bs-note--learning', 'data-usage-el': 'glucose-note' }, [
      el('p', { className: 'bs-note__learning', textContent: `Still learning how ${rec.name.toLowerCase()} affects you \u00B7 ${rec.n} of ${glu.MIN_PAIRS} meals with a reading at your test time` }),
    ]);
  }
  const note = el('div', { className: 'sodium-note bs-note', 'data-usage-el': 'glucose-note' }, [
    el('p', { className: 'bs-note__eyebrow', textContent: `YOUR BLOOD SUGAR \u00B7 AFTER ${(rec.mainMeal === 'snacks' ? 'snack' : rec.mainMeal).toUpperCase()}` }),
    el('p', { className: 'sodium-note__headline', textContent: `${rec.name} has run high for you \u2014 over target after ${rec.high} of ${rec.n} ${rec.n === 1 ? 'meal' : 'meals'} (avg ${rec.avg}).` }),
  ]);
  if (insight.compare) {
    const s = insight.compare;
    const atMeal = s.byMeal[mealType] || 0;
    const tail = atMeal === s.n ? mealLabel : `meals, ${atMeal} of them ${mealLabel}`;
    note.appendChild(el('div', { className: 'bs-note__swap' }, [
      el('p', { className: 'sodium-note__swap', textContent: `Also in your log: ${s.name.toLowerCase()}, in range after ${s.inRange} of ${s.n} ${tail} (avg ${s.avg}).` }),
    ]));
  }
  note.appendChild(el('p', { className: 'bs-note__foot', textContent: 'A pattern in your own log, not medical advice. Ask your care team before changing what you eat.' }));
  return note;
}

// ── Trends ──

export function renderGlucoseStats(summary, days, targets) {
  const stat = (label, value, cls = '') => el('div', { className: 'stat' }, [
    el('span', { className: `stat-value ${cls}`, textContent: value }),
    el('span', { className: 'stat-label', textContent: label }),
  ]);
  if (!summary) {
    return el('div', { className: 'daily-summary bs-stats' }, [
      el('p', { className: 'bs-empty', textContent: `No blood sugar readings in the last ${days} days. Add one from Daily.` }),
    ]);
  }
  return el('div', { className: 'daily-summary bs-stats' }, [
    el('div', { className: 'bs-stats__eyebrow', textContent: `BLOOD SUGAR \u00B7 LAST ${days} DAYS` }),
    el('div', { className: 'stats-row' }, [
      stat('In range', summary.inRangePct != null ? `${summary.inRangePct}%` : '\u2014', summary.inRangePct >= 80 ? 'down' : ''),
      stat('Fasting avg', summary.avgFasting != null ? String(summary.avgFasting) : '\u2014'),
      stat('After meals', summary.avgPostMeal != null ? String(summary.avgPostMeal) : '\u2014'),
      stat('Readings', String(summary.count)),
    ]),
    ...(summary.low ? [el('p', { className: 'bs-stats__low', textContent: `${summary.low} ${summary.low === 1 ? 'reading was' : 'readings were'} low (under ${glu.LOW}). Make sure your care team knows.` })] : []),
    ...(summary.offTime ? [el('p', { className: 'bs-stats__off', textContent: offTimeNote(summary, targets) })] : []),
  ]);
}

export function renderFoodsCard(groups, { onExport }) {
  const row = (r, good) => el('div', { className: 'bs-food' }, [
    el('div', { className: 'bs-food__name' }, [
      el('span', { textContent: r.name }),
      el('span', { className: 'bs-food__meal', textContent: r.mainMeal === 'snacks' ? 'snack' : r.mainMeal }),
    ]),
    el('div', { className: `bs-food__avg ${good ? 'is-good' : 'is-high'}`, textContent: `avg ${r.avg}` }),
    el('div', { className: 'bs-food__count', textContent: good ? `${r.inRange}/${r.n} in range` : `${r.high} of ${r.n} high` }),
  ]);
  const section = (caption, list, good) => (list.length ? [
    el('div', { className: 'macro-group-caption', textContent: caption }),
    ...list.slice(0, 5).map(r => row(r, good)),
  ] : []);
  const learning = groups.learning.length + groups.mixed.length;
  const nothing = !groups.high.length && !groups.good.length;
  return el('div', { className: 'daily-summary bs-foods', 'data-usage-section': 'glucose-foods' }, [
    el('h3', { className: 'bs-foods__hed', textContent: 'Your foods & blood sugar' }),
    ...(nothing ? [el('p', { className: 'bs-foods__sub', textContent: `Log meals and a reading after them. Once a food has ${glu.MIN_PAIRS} meals with a reading at your test time, it shows here.` })] : []),
    ...section('HAS RUN HIGH', groups.high, false),
    ...section('HAS STAYED IN RANGE', groups.good, true),
    ...(learning ? [el('p', { className: 'bs-foods__learning', textContent: `Still learning ${learning} ${learning === 1 ? 'food' : 'foods'} \u2014 each needs ${glu.MIN_PAIRS} meals with a reading at your test time, mostly agreeing.` })] : []),
    ...(nothing ? [] : [el('p', { className: 'bs-foods__learning', textContent: 'Patterns in your own log, not medical advice. Share them with your care team.' })]),
    el('button', { className: 'btn-secondary bs-export', type: 'button', textContent: 'Export for your care team', onClick: onExport }),
  ]);
}

export function renderReadingsLog(readings, targets, { onOpen }) {
  if (!readings.length) return null;
  const rows = [...readings].sort((a, b) => b.ts - a.ts).slice(0, 30).map(r => el('button', {
    className: 'bs-log__row', type: 'button', onClick: () => onOpen(r),
  }, [
    el('span', { className: 'bs-log__when', textContent: `${fmtDate(r.ts)} \u00B7 ${fmtTime(r.ts)}` }),
    el('span', { className: 'bs-log__type', textContent: `${glu.typeLabel(r.type)}${r.offTime ? ` \u00B7 ${fmtAfter(r.minutesAfter)}` : ''}` }),
    el('span', { className: `bs-log__val${STATUS_CLASS[glu.statusOf(r, targets)]}`, textContent: String(r.value) }),
  ]));
  return el('div', { className: 'daily-summary bs-log' }, [
    el('h3', { className: 'bs-foods__hed', textContent: 'Readings' }),
    ...rows,
  ]);
}

// ── Care-team report ──
// data = buildReportData(...) in app.js. Returns the printable page.
export function renderReport(data) {
  const { name, from, to, targets, summary, patterns, rows } = data;
  const stat = (label, value) => el('div', { className: 'rpt-stat' }, [
    el('div', { className: 'rpt-stat__v', textContent: value }),
    el('div', { className: 'rpt-stat__l', textContent: label }),
  ]);
  const table = (cols, body, cls) => el('table', { className: `rpt-table ${cls || ''}` }, [
    el('thead', {}, [el('tr', {}, cols.map(c => el('th', { textContent: c })))]),
    el('tbody', {}, body),
  ]);
  const patternRows = patterns.map(p => el('tr', {}, [
    el('td', { textContent: p.name }),
    el('td', { textContent: p.meal }),
    el('td', { textContent: String(p.n) }),
    el('td', { textContent: `${p.high} of ${p.n}${p.low ? ` (${p.low} low)` : ''}` }),
    el('td', { className: p.verdict === 'high' ? 'is-high' : '', textContent: String(p.avg) }),
  ]));
  const mealRows = rows.map(r => el('tr', { className: r.fasting ? 'is-fasting' : '' }, [
    el('td', { textContent: r.date }),
    el('td', { textContent: r.when }),
    el('td', { textContent: r.foods }),
    el('td', { textContent: r.carbs }),
    el('td', { className: r.high || r.low ? 'is-high' : '', textContent: r.reading }),
  ]));
  return el('div', { className: 'rpt-page' }, [
    el('header', { className: 'rpt-head' }, [
      el('div', {}, [
        el('h1', { textContent: 'Blood sugar & meals' }),
        el('p', { className: 'rpt-sub', textContent: `${name ? `${name} \u00B7 ` : ''}${from} \u2013 ${to}` }),
        el('p', { className: 'rpt-sub', textContent: `Targets: fasting under ${targets.fasting} \u00B7 ${targets.window} hr after meals under ${targets.postMeal} mg/dL` }),
      ]),
    ]),
    el('div', { className: 'rpt-stats' }, [
      stat('readings in range', summary && summary.inRangePct != null ? `${summary.inRangePct}%` : '\u2014'),
      stat('fasting average', summary && summary.avgFasting != null ? `${summary.avgFasting}` : '\u2014'),
      stat('after-meal average', summary && summary.avgPostMeal != null ? `${summary.avgPostMeal}` : '\u2014'),
      stat('readings', summary ? String(summary.count) : '0'),
    ]),
    ...(summary && summary.low ? [el('p', { className: 'rpt-low', textContent: `\u25BC ${summary.low} ${summary.low === 1 ? 'reading' : 'readings'} under ${glu.LOW} mg/dL in this period.` })] : []),
    ...(summary && summary.offTime ? [el('p', { className: 'rpt-note', textContent: offTimeNote(summary, targets) })] : []),
    el('h2', { textContent: 'Patterns in the log' }),
    patterns.length
      ? table(['Food', 'Meal', 'Meals paired', 'Over target', 'Avg after'], patternRows, 'rpt-patterns')
      : el('p', { className: 'rpt-note', textContent: `No food has ${glu.MIN_PAIRS} meals with a reading at the test time yet.` }),
    el('p', { className: 'rpt-note', textContent: `A food is listed once it has ${glu.MIN_PAIRS}+ meals with a reading ${glu.ON_TIME[targets.window].join('\u2013')} minutes after eating, and \u226575% of them agree. Readings at other times are listed below but not counted. A reading counts toward the meal\u2019s main carb source (and any food with at least half as many carbs).` }),
    el('h2', { textContent: 'Meals & readings' }),
    table(['Date', 'Meal \u00B7 time', 'Foods', 'Carbs', 'Reading \u00B7 after'], mealRows, 'rpt-meals'),
    el('p', { className: 'rpt-foot', textContent: `\u25B2 above target. \u25BC under ${glu.LOW}. * not taken ${glu.ON_TIME[targets.window].join('\u2013')} minutes after eating, so not counted as in range. Patterns are from the patient\u2019s own food and glucose log, not a clinical assessment. Carb counts are estimates from food databases and labels.` }),
  ]);
}

// Report rows + CSV from the same data.
export function reportCsv(data) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [['date', 'meal_or_reading', 'time', 'foods', 'carbs_g', 'glucose_mg_dl', 'minutes_after_meal', 'above_target', 'below_70', 'at_test_time'].join(',')];
  for (const r of data.csv) lines.push(r.map(esc).join(','));
  return lines.join('\n');
}

export { fmtDateKey, fmtAfter };
