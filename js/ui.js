// ui.js — DOM rendering helpers
import { track } from './usage.js';

export function $(sel, parent = document) {
  return parent.querySelector(sel);
}

export function $$(sel, parent = document) {
  return [...parent.querySelectorAll(sel)];
}

export function el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') e.className = v;
    else if (k === 'textContent') e.textContent = v;
    else if (k === 'innerHTML') e.innerHTML = v;
    else if (k.startsWith('on')) {
      e.addEventListener(k.slice(2).toLowerCase(), v);
      // Marks the element as interactive for gesture instrumentation (js/gestures.js dead-tap detection).
      e.setAttribute('data-tappable', '');
    }
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else e.setAttribute(k, v);
  }
  for (const child of children) {
    if (typeof child === 'string') e.appendChild(document.createTextNode(child));
    else if (child) e.appendChild(child);
  }
  return e;
}

// ── SVG icon helper ──

export function svgIcon(id, size = 16) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${id}`);
  svg.appendChild(use);
  return svg;
}

// ── Progress Ring ──

// Threshold logic: 0-49% = over(red), 50-84% = warn(yellow), 85-100% = good(green), >100% = over(red).
// `floor` (nursing mode): the goal is a minimum to reach, so going past it stays green.
export function getRingColorClass(current, goal, { floor = false } = {}) {
  const pct = goal > 0 ? Math.min((current / goal) * 100, 100) : 0;
  if (current > goal && !floor) return 'ring-fill--over';
  if (pct >= 85) return 'ring-fill--good';
  if (pct >= 50) return 'ring-fill--warn';
  return 'ring-fill--over';
}

export function renderRing(current, goal, label, unit = '', size = 120, stroke = 10, { floor = false } = {}) {
  const pct = goal > 0 ? Math.min((current / goal) * 100, 100) : 0;
  const colorClass = getRingColorClass(current, goal, { floor });

  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (pct / 100) * circ;
  const center = size / 2;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('class', 'ring-svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.innerHTML = `
    <circle cx="${center}" cy="${center}" r="${r}" fill="none" class="ring-track" stroke-width="${stroke}"/>
    <circle cx="${center}" cy="${center}" r="${r}" fill="none" stroke-width="${stroke}"
      stroke-dasharray="${circ}" stroke-dashoffset="${offset}"
      transform="rotate(-90 ${center} ${center})" class="ring-fill ${colorClass}"/>
  `;

  const wrapper = el('div', { className: 'ring-wrapper ring-calorie' });
  wrapper.appendChild(svg);
  wrapper.appendChild(el('div', { className: 'ring-label' }, [
    el('span', { className: 'ring-current', textContent: `${Math.round(current)}` }),
    el('span', { className: 'ring-goal', textContent: floor ? `at least ${goal}${unit}` : `/ ${goal}${unit}` }),
    el('span', { className: 'ring-name', textContent: label }),
  ]));
  return wrapper;
}

// ── Progress Bar (kept for food details modal etc.) ──

// ── Macro card (replaces individual macro rings) ──

// `inverse` cards (added sugar, sodium, saturated fat — the "keep under" row) use inverse
// coloring: low is good (green), high is bad (warn/over/purple-over-goal).
// `incomplete` shows a "~" prefix on the value + a muted hint, for totals built
// from partially-unknown data (e.g. sodium/fiber when a logged food has no known
// value; `missing` names the nutrient in the hint) — see the "never fake a zero"
// guardrail in CLAUDE.md. `overIsFine` skips the red over-goal treatment on
// non-inverse cards for nutrients where exceeding the goal isn't a problem (fiber,
// protein). `bloom` (default on) gives a BUILD-TOWARD card (non-inverse) a soft
// green glow once it reaches its goal — a finish-line reward, never a live
// meter. Keep-under (inverse) cards never bloom; the quiet carbs/fat footer
// cards pass `bloom: false` so only Protein and Fiber ever do.
export function getMacroCardClass(current, goal, inverse = false, { overIsFine = false, bloom = true } = {}) {
  const pct = goal > 0 ? Math.min((current / goal) * 100, 100) : 0;
  const over = current > goal;

  let cardClass = 'macro-card';

  if (inverse) {
    cardClass += ' macro-card--inverse';
    if (over) {
      cardClass += ' inverse-purple';
    } else if (pct >= 85) {
      cardClass += ' inverse-over';
    } else if (pct >= 40) {
      cardClass += ' inverse-warn';
    }
    // else: green (default via CSS)
  } else {
    if (over && !overIsFine) cardClass += ' over';
    if (bloom && goal > 0 && current >= goal) cardClass += ' macro-card--bloom';
  }
  return cardClass;
}

export function renderMacroCard(label, current, goal, unit = 'g', inverse = false, { incomplete = false, missing = 'sodium', overIsFine = false, bloom = true } = {}) {
  const pct = goal > 0 ? Math.min((current / goal) * 100, 100) : 0;
  const cardClass = getMacroCardClass(current, goal, inverse, { overIsFine, bloom });

  const barFillEl = el('div', {});
  barFillEl.style.width = `${pct}%`;

  const valueText = `${incomplete ? '~' : ''}${String(Math.round(current))}`;

  const card = el('div', { className: cardClass, 'data-usage-el': 'macro-card-' + label.toLowerCase().replace(/[^a-z]+/g, '-') }, [
    el('div', { className: 'macro-card__label', textContent: label }),
    el('div', { className: 'macro-card__value' }, [
      el('b', { textContent: valueText }),
      el('span', { textContent: `/${goal}${unit}` }),
    ]),
    el('div', { className: 'macro-card__bar' }, [barFillEl]),
    ...(incomplete ? [el('div', { className: 'macro-card__hint', textContent: `some items missing ${missing}` })] : []),
  ]);

  return card;
}

// ── Carbs & fat footer (demoted macros) ──
// A calm one-liner by default ("Carbs Xg · Fat Yg" totals); escalates to an
// amber, sodium-note-style alert only when CARBS run over carbGoal * 1.1 or
// SATURATED fat (not total fat) runs over satFatGoal * 1.1. Under-goal never
// flags. Tapping expands full cards: Carbs + Fat (total) + Saturated fat.

export const MACRO_FOOTER_THRESHOLD = 1.1; // flag when current > goal * 1.1

// Session-level so the expanded state survives the full re-render on every
// log / date change (the Daily view is rebuilt from scratch each time).
let macroFooterOpen = false;

export function getMacroFooterStatus(totals, goals) {
  const carbs = totals.carbs || 0;
  const fat = totals.fat || 0;
  const satFat = totals.saturatedFat || 0;
  const satFatIncomplete = !!totals.satFatIncomplete;
  const carbsGoal = goals.carbs && goals.carbs > 0 ? goals.carbs : 200;
  const fatGoal = goals.fat && goals.fat > 0 ? goals.fat : 65;
  const satFatGoal = goals.satFatGoal && goals.satFatGoal > 0 ? goals.satFatGoal : 20;
  // Nursing mode demotes sugar and sodium into this footer too (still logged,
  // still escalate) so the headline lines can carry water and caffeine.
  const nursing = !!goals.nursing;
  const sugar = totals.addedSugars || 0;
  const sodium = totals.sodium || 0;
  const sugarGoal = goals.addedSugars && goals.addedSugars > 0 ? goals.addedSugars : 25;
  const sodiumGoal = goals.sodiumGoal && goals.sodiumGoal > 0 ? goals.sodiumGoal : 2300;
  return {
    nursing, sugar, sodium, sugarGoal, sodiumGoal,
    sodiumIncomplete: !!totals.sodiumIncomplete,
    sugarHigh: nursing && sugar > sugarGoal * MACRO_FOOTER_THRESHOLD,
    // Known sodium is a floor, so an overage on known data is genuine.
    sodiumHigh: nursing && sodium > sodiumGoal * MACRO_FOOTER_THRESHOLD,
    carbs, fat, satFat, satFatIncomplete, carbsGoal, fatGoal, satFatGoal,
    // GDM: carbs are budgeted per meal by her care team. A daily "too many" warning
    // could push toward eating too few.
    carbsHigh: !(goals.gdm && !nursing) && carbs > carbsGoal * MACRO_FOOTER_THRESHOLD,
    // Keys off KNOWN saturated fat only (unknowns are never guessed at). The
    // total sums known values, so when some items are unknown it is a floor:
    // exceeding the limit on known data alone is a genuine overage, never a
    // false alarm.
    satFatHigh: satFat > satFatGoal * MACRO_FOOTER_THRESHOLD,
  };
}

// The footer's one-line text (calm totals by default; alert copy when high).
export function getMacroFooterText(totals, goals) {
  const st = getMacroFooterStatus(totals, goals);
  const { carbs, fat, satFat, satFatIncomplete, carbsGoal, satFatGoal, carbsHigh, satFatHigh } = st;

  // When sat fat is partly unknown the total is a floor, so say "at least".
  const satFatText = satFatIncomplete ? `at least ${satFat}g` : `${satFat}g`;

  if (st.nursing) {
    const highs = [];
    if (carbsHigh) highs.push(`carbs ${carbs}g vs ${carbsGoal}g`);
    if (satFatHigh) highs.push(`saturated fat ${satFatText} vs ${satFatGoal}g`);
    if (st.sugarHigh) highs.push(`sugar ${st.sugar}g vs ${st.sugarGoal}g`);
    if (st.sodiumHigh) highs.push(`sodium ${st.sodiumIncomplete ? 'at least ' : ''}${st.sodium}mg vs ${st.sodiumGoal}mg`);
    if (highs.length) return `Running high \u2014 ${highs.join(', ')}.`;
    return `Carbs ${carbs}g \u00B7 Fat ${fat}g \u00B7 Sugar ${st.sugar}g \u00B7 Sodium ${st.sodiumIncomplete ? '~' : ''}${st.sodium}mg`;
  }

  if (carbsHigh && satFatHigh) {
    return `Carbs and saturated fat running high \u2014 ${carbs}g vs ${carbsGoal}g carbs, ${satFatText} vs ${satFatGoal}g saturated fat limit.`;
  } else if (satFatHigh) {
    return `Saturated fat running high \u2014 ${satFatText} vs ${satFatGoal}g limit. Carbs are fine.`;
  } else if (carbsHigh) {
    return `Carbs running high \u2014 ${carbs}g vs ${carbsGoal}g target.${satFatIncomplete ? '' : ' Saturated fat is fine.'}`;
  } else if (carbs === 0 && fat === 0) {
    return 'Carbs 0g \u00B7 Fat 0g';
  } else if (satFatIncomplete) {
    // Don't claim "in range" while saturated fat is partly unknown.
    return `Carbs ${carbs}g \u00B7 Fat ${fat}g`;
  }
  // GDM: no verdict on the day's carbs in either direction (too few is a risk too).
  if (goals.gdm) return `Carbs ${carbs}g \u00B7 Fat ${fat}g`;
  return `\u2713 Carbs ${carbs}g \u00B7 Fat ${fat}g \u2014 in range`;
}

export function renderMacroFooter(totals, goals) {
  const st = getMacroFooterStatus(totals, goals);
  const { carbs, fat, satFat, satFatIncomplete, carbsGoal, fatGoal, satFatGoal, carbsHigh, satFatHigh } = st;
  const alert = carbsHigh || satFatHigh || st.sugarHigh || st.sodiumHigh;
  const text = getMacroFooterText(totals, goals);

  const chevron = el('span', { className: 'macro-footer__chevron', textContent: '\u203A' });
  chevron.setAttribute('aria-hidden', 'true');
  const toggle = el('button', {
    type: 'button',
    className: 'macro-footer__toggle' + (alert ? ' macro-footer__toggle--alert' : ''),
  }, [
    el('span', { className: 'macro-footer__text', textContent: text }),
    chevron,
  ]);

  // Carbs + Fat (total) side by side; Saturated fat (keep-under, inverse-colored
  // like sodium/sugar) spans the row beneath. None of these ever bloom.
  const satFatCard = renderMacroCard('SATURATED FAT', satFat, satFatGoal, 'g', true, { incomplete: satFatIncomplete, missing: 'saturated fat' });
  satFatCard.classList.add('macro-card--span');
  const detail = el('div', { className: 'macro-row macro-row--footer' }, [
    renderMacroCard('CARBS', carbs, carbsGoal, 'g', false, { bloom: false, overIsFine: !!goals.gdm && !st.nursing }),
    renderMacroCard('FAT', fat, fatGoal, 'g', false, { bloom: false }),
    satFatCard,
    ...(st.nursing ? [
      renderMacroCard('SUGAR', st.sugar, st.sugarGoal, 'g', true),
      renderMacroCard('SODIUM', st.sodium, st.sodiumGoal, 'mg', true, { incomplete: st.sodiumIncomplete }),
    ] : []),
  ]);

  const wrapper = el('div', { className: 'macro-footer', 'data-usage-section': 'macro-footer' }, [toggle, detail]);
  const apply = () => {
    wrapper.classList.toggle('is-open', macroFooterOpen);
    toggle.setAttribute('aria-expanded', String(macroFooterOpen));
    detail.hidden = !macroFooterOpen;
  };
  toggle.addEventListener('click', () => {
    macroFooterOpen = !macroFooterOpen;
    apply();
    track('footer', { open: macroFooterOpen });
  });
  apply();
  return wrapper;
}

// ── Daily summary (compact hero) ──
// One card: the calorie ring beside the four headline macros as lines (each
// keeps its value / goal / progress bar), then the quiet carbs & fat footer.
// Kept short on purpose so the meals and Log stay on the first screen.

// A macro card laid out as a single line (label left, value right, bar under).
// Same classes and colour rules as renderMacroCard — only the layout differs.
function renderMacroLine(...args) {
  const line = renderMacroCard(...args);
  line.classList.add('macro-card--line');
  return line;
}

// Nursing mode: when to say something about the calorie floor. Quiet during the
// day (the ring already shows progress); speaks up in the evening while there is
// still time to eat, or on a past day that ended well short.
// Pure. Returns { headline, sub } or null.
export function getFloorNote(totals, goals, { isToday = false, hour = 0, logged = false } = {}) {
  if (!goals.nursing || !logged) return null;
  const floor = goals.calories > 0 ? goals.calories : 0;
  if (!floor) return null;
  const cals = totals.calories || 0;
  const gap = Math.round(floor - cals);
  if (isToday) {
    if (hour < 17 || cals >= floor * 0.75) return null;
    const proteinShort = (totals.protein || 0) < (goals.protein || 0) * 0.75;
    return {
      headline: `${gap} to go before your floor`,
      sub: proteinShort ? 'Something with protein would close most of it.' : 'A snack or a bigger dinner would close it.',
    };
  }
  if (cals >= floor * 0.85) return null;
  return { headline: `Ended ${gap} under your floor`, sub: '' };
}

export function renderFloorNote(note) {
  return el('div', { className: 'sodium-note floor-note', 'data-usage-el': 'floor-note' }, [
    el('p', { className: 'sodium-note__headline', textContent: note.headline }),
    ...(note.sub ? [el('p', { className: 'sodium-note__swap', textContent: note.sub })] : []),
  ]);
}

// Nursing mode headline lines: BUILD TOWARD protein / fiber / water, KEEP UNDER
// caffeine. Sugar and sodium move to the footer. `water` is the day's cup count.
function renderNursingLines(totals, goals, { water = 0, onAddWater } = {}) {
  const fiberGoal = goals.fiberGoal && goals.fiberGoal > 0 ? goals.fiberGoal : 30;
  const waterGoal = goals.waterGoal && goals.waterGoal > 0 ? goals.waterGoal : 12;
  const caffeineGoal = goals.caffeineGoal && goals.caffeineGoal > 0 ? goals.caffeineGoal : 300;
  const caption = (text) => el('div', { className: 'macro-group-caption', 'data-usage-el': 'macro-caption', textContent: text });

  const waterLine = renderMacroLine('WATER', water, waterGoal, ' cups', false, { overIsFine: true });
  if (onAddWater) {
    const plus = el('button', { className: 'round-ghost water-line__add', type: 'button', 'aria-label': 'Add a cup of water', onClick: onAddWater });
    plus.appendChild(svgIcon('i-plus', 12));
    waterLine.querySelector('.macro-card__value').appendChild(plus);
  }

  return el('div', { className: 'macro-lines', 'data-usage-section': 'macro-cards' }, [
    caption('BUILD TOWARD'),
    renderMacroLine('PROTEIN', totals.protein || 0, goals.protein || 90, 'g', false, { overIsFine: true }),
    renderMacroLine('FIBER', totals.fiber || 0, fiberGoal, 'g', false, { incomplete: !!totals.fiberIncomplete, missing: 'fiber', overIsFine: true }),
    waterLine,
    caption('KEEP UNDER'),
    renderMacroLine('CAFFEINE', totals.caffeine || 0, caffeineGoal, 'mg', true, { incomplete: !!totals.caffeineIncomplete, missing: 'caffeine' }),
  ]);
}

export function renderDailySummary(totals, goals, opts = {}) {
  const card = el('div', { className: 'daily-summary daily-summary--compact', 'data-usage-el': 'summary-card' });
  const nursing = !!goals.nursing;

  const ring = el('div', { className: 'rings-container', 'data-usage-section': 'ring', 'data-usage-el': 'calorie-ring' }, [
    renderRing(totals.calories, goals.calories, 'Calories', '', 104, 9, { floor: nursing }),
  ]);

  // "Build toward": protein / fiber — exceeding is fine (never red), and each
  // blooms green on reaching its goal. "Keep under": added sugar / sodium —
  // inverse-colored (low = good). "~" + hint when a logged food's value is
  // unknown (never faked to 0).
  const fiberGoal = goals.fiberGoal && goals.fiberGoal > 0 ? goals.fiberGoal : 30;
  const sugarGoal = goals.addedSugars && goals.addedSugars > 0 ? goals.addedSugars : 25;
  const sodiumGoal = goals.sodiumGoal && goals.sodiumGoal > 0 ? goals.sodiumGoal : 2300;
  const caption = (text) => el('div', { className: 'macro-group-caption', 'data-usage-el': 'macro-caption', textContent: text });
  const lines = nursing ? renderNursingLines(totals, goals, opts) : el('div', { className: 'macro-lines', 'data-usage-section': 'macro-cards' }, [
    caption('BUILD TOWARD'),
    renderMacroLine('PROTEIN', totals.protein || 0, goals.protein || 150, 'g', false, { overIsFine: true }),
    renderMacroLine('FIBER', totals.fiber || 0, fiberGoal, 'g', false, { incomplete: !!totals.fiberIncomplete, missing: 'fiber', overIsFine: true }),
    caption('KEEP UNDER'),
    renderMacroLine('SUGAR', totals.addedSugars || 0, sugarGoal, 'g', true),
    renderMacroLine('SODIUM', totals.sodium || 0, sodiumGoal, 'mg', true, { incomplete: !!totals.sodiumIncomplete }),
  ]);

  card.appendChild(el('div', { className: 'daily-summary__top' }, [ring, lines]));
  // Carbs & fat — demoted to a quiet footer (still logged, summed, goal-editable).
  card.appendChild(renderMacroFooter(totals, goals));
  return card;
}

// ── 7-day bars (Trends) ──
// Pure: turns a week of day totals into bar rows for protein, fiber and sodium.
// `days` = [{ date, logged, totals }] oldest first. A day with nothing logged is
// 'empty' (never drawn as a zero). Sodium under goal on a day with unknown
// values is 'unknown', not 'under' — a partial total can't prove a good day.
export function getWeekBars(days, goals) {
  const fiberGoal = goals.fiberGoal && goals.fiberGoal > 0 ? goals.fiberGoal : 30;
  const sodiumGoal = goals.sodiumGoal && goals.sodiumGoal > 0 ? goals.sodiumGoal : 2300;
  // Nursing mode: the week is about eating and drinking enough — calories
  // against the floor, protein, water (totals.water = that day's cups).
  const defs = goals.nursing ? [
    { key: 'calories', label: 'CALORIES', goal: goals.calories || 2400, build: true },
    { key: 'protein', label: 'PROTEIN', goal: goals.protein || 90, build: true },
    { key: 'water', label: 'WATER', goal: goals.waterGoal > 0 ? goals.waterGoal : 12, build: true },
  ] : [
    { key: 'protein', label: 'PROTEIN', goal: goals.protein || 150, build: true },
    { key: 'fiber', label: 'FIBER', goal: fiberGoal, build: true },
    { key: 'sodium', label: 'SODIUM', goal: sodiumGoal, build: false, incompleteKey: 'sodiumIncomplete' },
  ];
  const loggedCount = days.filter(d => d.logged).length;
  return defs.map(def => {
    const values = days.map(d => (d.logged ? Number(d.totals[def.key]) || 0 : 0));
    const scale = Math.max(def.goal * 1.25, ...values, 1);
    let count = 0;
    const bars = days.map((d, i) => {
      if (!d.logged) return { date: d.date, state: 'empty', pct: 0, value: null };
      const value = values[i];
      let state;
      if (def.build) {
        state = value >= def.goal ? 'hit' : 'miss';
        if (state === 'hit') count++;
      } else if (value > def.goal) {
        state = 'over';
        count++;
      } else {
        state = d.totals[def.incompleteKey] ? 'unknown' : 'under';
      }
      return { date: d.date, state, pct: Math.max(6, Math.round((value / scale) * 100)), value: Math.round(value) };
    });
    const summary = loggedCount === 0
      ? 'NO DAYS LOGGED'
      : `${def.build ? 'HIT' : 'OVER'} ${count} OF ${loggedCount}`;
    return {
      key: def.key, label: def.label, goal: def.goal, bars, count, loggedCount, summary,
      goalPct: Math.round((def.goal / scale) * 100),
      warn: !def.build && count >= 3,
    };
  });
}

export function renderWeekBars(days, goals) {
  const rows = getWeekBars(days, goals);
  const card = el('div', { className: 'week-bars', 'data-usage-section': 'week-bars' });
  rows.forEach(row => {
    card.appendChild(el('div', { className: 'week-bars__head' }, [
      el('span', { textContent: row.label }),
      el('span', { className: row.warn ? 'is-warn' : '', textContent: row.summary }),
    ]));
    const chart = el('div', { className: 'week-bars__chart', 'data-usage-el': `week-bars-${row.key}` });
    const goalLine = el('div', { className: 'week-bars__goal' });
    goalLine.style.bottom = `${row.goalPct}%`;
    chart.appendChild(goalLine);
    row.bars.forEach(bar => {
      const b = el('div', { className: `week-bars__bar week-bars__bar--${bar.state}` });
      b.style.height = bar.state === 'empty' ? '3px' : `${bar.pct}%`;
      if (bar.value !== null) b.setAttribute('title', `${bar.value}`);
      chart.appendChild(b);
    });
    card.appendChild(chart);
  });
  card.appendChild(el('div', { className: 'week-bars__days' }, days.map(d =>
    el('span', { textContent: new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'narrow' }) }))));
  return card;
}

// ── Compared with your usual (Trends) ──
// Draws the model from js/compare.js. One rule keeps it readable: the picture
// and its colour are the user's TARGET, the words on the right are their USUAL.

const fmtNum = (n) => Math.round(n).toLocaleString('en-US');

function compareValue(row) {
  const unit = row.unit === '%' ? '%' : row.unit ? ` ${row.unit}` : '';
  const value = row.value === null ? '\u2014' : `${row.approx ? '~' : ''}${fmtNum(row.value)}`;
  return el('div', {}, [
    el('span', { className: 'cmp__name', textContent: row.label }),
    el('span', { className: 'cmp__val' }, [
      value,
      el('small', { textContent: `${row.target ? ` / ${fmtNum(row.target)}` : ''}${unit}` }),
    ]),
  ]);
}

function compareSay(row) {
  return el('span', { className: `cmp__say${/^\d/.test(row.say) ? '' : ' cmp__say--quiet'}`, textContent: row.say });
}

function compareTrack(row) {
  if (!row.target) {
    return el('span', { className: 'cmp__usual', textContent: row.usual === null ? '' : `usually ${fmtNum(row.usual)}` });
  }
  const pct = (n) => `${Math.min(100, (n / row.target) * 100)}%`;
  const fill = el('div', { className: 'cmp__fill' });
  fill.style.width = pct(row.value);
  const track = el('div', {
    className: `cmp__track${row.state ? ` is-${row.state}` : ''}`,
    role: 'img',
    'aria-label': `${fmtNum(row.value)} of ${fmtNum(row.target)}${row.usual === null ? '' : `, usually ${fmtNum(row.usual)} by now`}`,
  }, [fill]);
  if (row.usual !== null) {
    const tick = el('div', { className: 'cmp__tick' });
    tick.style.left = pct(row.usual);
    track.appendChild(tick);
  }
  return track;
}

function compareWeekBars(row) {
  const scale = Math.max(row.target || 0, ...row.weeks.map(w => w || 0), 1) * 1.06;
  const chart = el('div', {
    className: `cmp__weeks${row.state ? ` is-${row.state}` : ''}`,
    role: 'img',
    'aria-label': `Weekly averages, oldest first: ${row.weeks.map(w => (w === null ? 'too little logged' : fmtNum(w))).join(', ')}${row.target ? `. Target ${fmtNum(row.target)}` : ''}`,
  }, row.weeks.map(w => {
    const bar = el('div', { className: `cmp__bar${w === null ? ' cmp__bar--none' : ''}` });
    if (w !== null) bar.style.height = `${(w / scale) * 100}%`;
    return bar;
  }));
  if (row.target) {
    const line = el('div', { className: 'cmp__target' });
    line.style.bottom = `${(row.target / scale) * 100}%`;
    chart.appendChild(line);
  }
  return chart;
}

function comparePart({ title, versus, sub, key, rows, picture, note, usageEl }) {
  return el('section', { className: 'cmp__part', 'data-usage-el': usageEl }, [
    el('div', { className: 'cmp__head' }, [
      el('h3', { className: 'cmp__hed', textContent: title }),
      versus ? el('span', { className: 'cmp__vs', textContent: versus }) : null,
    ]),
    sub ? el('p', { className: 'cmp__sub' }, [
      sub,
      ...(key ? [el('span', { className: `cmp__key cmp__key--${key.mark}` }), key.text] : []),
    ]) : null,
    rows.length ? el('div', { className: 'cmp__rows' }, rows.map(row =>
      el('div', { className: 'cmp__row' }, [compareValue(row), picture(row), compareSay(row)]))) : null,
    note ? el('p', { className: 'cmp__note', textContent: note }) : null,
  ]);
}

export function renderCompareCard({ today, week, starter }) {
  const card = el('div', { className: 'cmp', 'data-usage-section': 'compare' });
  if (starter) {
    card.appendChild(comparePart({ title: 'Compared with your usual', rows: [], note: starter, usageEl: 'compare-starter' }));
    return card;
  }
  if (today) {
    card.appendChild(comparePart({
      title: 'Today so far',
      versus: today.hasUsual ? 'vs usual' : '',
      sub: `${today.meals}.`,
      key: today.hasUsual ? { mark: 'tick', text: 'usual by now' } : null,
      rows: today.rows, picture: compareTrack, note: today.note, usageEl: 'compare-today',
    }));
  }
  if (week) {
    card.appendChild(comparePart({
      title: 'Last 7 days',
      versus: week.versus,
      sub: week.rows.length ? 'Daily average, week by week.' : '',
      key: week.rows.some(r => r.target) ? { mark: 'line', text: 'target' } : null,
      rows: week.rows, picture: compareWeekBars, note: week.note, usageEl: 'compare-week',
    }));
  }
  return card;
}

// ── Nursing nutrients (Trends, nursing mode) ──
// Calcium, iodine, choline and DHA matter more while nursing, but food-database
// coverage for them is too sparse to total honestly. So, like potassium, they are
// GUIDANCE (foods worth eating), never a tracked number.
export const NURSING_FOODS = [
  { nutrient: 'Choline', foods: 'Eggs, chicken, beef, salmon' },
  { nutrient: 'Calcium', foods: 'Yogurt, milk, cheese, fortified soy milk, sardines' },
  { nutrient: 'Iodine', foods: 'Dairy, eggs, cod, iodized salt' },
  { nutrient: 'DHA', foods: 'Salmon, sardines, trout' },
];

export function renderNursingFoodsCard() {
  return el('div', { className: 'daily-summary nursing-foods', 'data-usage-section': 'nursing-foods' }, [
    el('h3', { className: 'nursing-foods__hed', textContent: 'Foods worth keeping in rotation' }),
    el('p', { className: 'nursing-foods__sub', textContent: 'Nursing raises the need for a few nutrients that food labels rarely list, so they are suggested here, not totalled.' }),
    ...NURSING_FOODS.map(row => el('div', { className: 'nursing-foods__row' }, [
      el('span', { className: 'nursing-foods__nutrient', textContent: row.nutrient }),
      el('span', { className: 'nursing-foods__list', textContent: row.foods }),
    ])),
  ]);
}

// ── Opportunity card (top of Trends) ──
// Driven by js/opportunity.js — one ranked insight across the week's food
// over a rolling window. Reuses the .insight-card visual language.

const OPP_ICONS = {
  warn: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L4 14h7v8l9-12h-7V2z"/></svg>',
  good: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
  neutral: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="3"/></svg>',
};

export function renderOpportunityCard(opportunity) {
  const opp = opportunity || { tone: 'neutral', eyebrow: 'THIS WEEK', headline: 'Keep logging to unlock insights', sub: 'A few more days of data sharpens your weekly opportunity.', series: null };
  const tone = opp.tone || 'neutral';

  const card = el('div', { className: `daily-summary insight-card insight-card--${tone}`, 'data-usage-section': 'opportunity' });

  // Head
  const headEl = el('div', { className: 'insight-card__head' });
  const iconEl = el('span', { className: 'insight-card__icon' });
  iconEl.innerHTML = OPP_ICONS[tone] || OPP_ICONS.neutral;
  headEl.appendChild(iconEl);
  headEl.appendChild(el('span', { className: 'insight-card__eyebrow', textContent: opp.eyebrow || 'THIS WEEK' }));
  card.appendChild(headEl);

  // Headline
  card.appendChild(el('h2', { className: 'insight-card__hed', 'data-usage-el': 'opportunity-headline', textContent: opp.headline }));

  // Sub
  if (opp.sub) card.appendChild(el('p', { className: 'insight-card__sub', textContent: opp.sub }));

  // Real chart from the winning insight's series
  if (opp.series && opp.series.values && opp.series.values.length) {
    const { values, labels, highlight } = opp.series;
    const max = Math.max(...values, 1);
    const min = Math.min(...values.filter(v => v > 0), 0);
    const range = (max - min) || 1;
    const hlClass = tone === 'good' ? 'hit' : 'warn';

    const chartEl = el('div', { className: 'insight-card__chart' });
    values.forEach((v, i) => {
      const h = v > 0 ? Math.round(14 + ((v - min) / range) * 34) : 6; // 48px at most: what fits the box
      const bar = el('div', { className: `bar${highlight && highlight[i] ? ' ' + hlClass : ''}` });
      bar.style.setProperty('--h', `${h}px`);
      bar.appendChild(el('span', { textContent: (labels && labels[i]) || '' }));
      chartEl.appendChild(bar);
    });
    card.appendChild(chartEl);
  }

  return card;
}

// ── Meal Section ──

export function renderMealSection(mealType, foods, { onAdd, onRemove, onToggleFav, onFoodClick, onSaveMeal }, favorites = [], { showCaffeine = false, gdm = null } = {}) {
  const mealIconMap = {
    breakfast: 'i-meal-breakfast',
    lunch:     'i-meal-lunch',
    dinner:    'i-meal-dinner',
    snacks:    'i-meal-snacks',
  };

  const mealCals = foods.reduce((sum, f) => sum + (f.calories || 0) * (f.servings || 1), 0);

  const foodItems = foods.map(food => {
    const cals = Math.round((food.calories || 0) * (food.servings || 1));
    const baseServing = formatServing(food);
    const servLabel = food.servings && food.servings !== 1
      ? `${food.servings} × ${baseServing}`.trim()
      : baseServing;

    const isFav = favorites.some(f => f.name === food.name);

    // Star button with SVG icon
    const favBtn = el('button', {
      className: `btn-icon btn-fav${isFav ? ' active is-fav' : ''}`,
      title: isFav ? 'Remove from favorites' : 'Add to favorites',
      onClick: (e) => {
        e.stopPropagation();
        const nowFav = favBtn.classList.toggle('active');
        favBtn.classList.toggle('is-fav', nowFav);
        favBtn.innerHTML = '';
        favBtn.appendChild(svgIcon(nowFav ? 'i-star-fill' : 'i-star', 16));
        onToggleFav(food, nowFav, mealType);
      },
    });
    favBtn.appendChild(svgIcon(isFav ? 'i-star-fill' : 'i-star', 16));

    // Remove button with SVG icon
    const removeBtn = el('button', {
      className: 'btn-icon btn-remove',
      title: 'Remove',
      onClick: (e) => {
        e.stopPropagation();
        onRemove(mealType, food.id);
      },
    });
    removeBtn.appendChild(svgIcon('i-close', 14));

    const caffeineMg = showCaffeine && food.caffeine > 0 ? Math.round(food.caffeine * (food.servings || 1)) : 0;
    const detailText = (servLabel ? `${servLabel} — ${cals} cal` : `${cals} cal`)
      + (caffeineMg ? ` \u00B7 ${caffeineMg} mg caffeine` : '');
    const foodItemEl = el('div', { className: 'food-item' }, [
      el('div', { className: 'food-info' }, [
        el('span', { className: 'food-name', textContent: food.name }),
        el('span', { className: 'food-detail', textContent: detailText }),
      ]),
      el('div', { className: 'food-actions' }, [favBtn, removeBtn]),
    ]);

    foodItemEl.setAttribute('data-tappable', ''); // click via addEventListener (see gestures.js)
    foodItemEl.addEventListener('click', () => {
      if (onFoodClick) onFoodClick(mealType, food);
    });

    return foodItemEl;
  });

  const isEmpty = foods.length === 0;

  // Meal icon
  const mealIconEl = el('span', { className: 'meal-icon' });
  mealIconEl.appendChild(svgIcon(mealIconMap[mealType] || 'i-meal-snacks', 18));

  // Add button with SVG icon
  const addBtn = el('button', {
    className: 'btn-add',
    'aria-label': `Add to ${mealType}`,
    onClick: (e) => { e.stopPropagation(); onAdd(mealType, 'meal-card'); },
  });
  addBtn.appendChild(svgIcon('i-plus', 14));

  // Calorie display
  const calsEl = el('div', { className: 'meal-cals', 'data-usage-el': 'meal-total' }, [
    document.createTextNode(String(Math.round(mealCals))),
  ]);
  const calsUnit = el('span', { className: 'meal-cals__unit', textContent: 'kcal' });
  calsEl.appendChild(calsUnit);

  const section = el('div', {
    className: `meal-section meal-section--${mealType}${isEmpty ? ' is-empty meal-section--empty' : ''}`,
    'data-usage-section': `meal-${mealType}`,
  });

  const header = el('div', { className: 'meal-header', 'data-usage-el': 'meal-header' }, [
    mealIconEl,
    el('div', { className: 'meal-title-block' }, [
      el('div', { className: 'meal-title', textContent: capitalize(mealType) }),
      ...(gdm ? [renderMealGdmLine(foods, gdm)] : []),
    ]),
    calsEl,
    addBtn,
  ]);

  section.appendChild(header);
  foodItems.forEach(fi => section.appendChild(fi));

  // Quiet "Save as meal" affordance — only worth showing once there's a combo (2+ foods)
  if (foods.length >= 2 && onSaveMeal) {
    const saveMealBtn = el('button', {
      className: 'meal-save-link',
      type: 'button',
      onClick: (e) => { e.stopPropagation(); onSaveMeal(mealType); },
    });
    saveMealBtn.appendChild(svgIcon('i-bookmark-plus', 14));
    saveMealBtn.appendChild(document.createTextNode(' Save as meal'));
    section.appendChild(saveMealBtn);
  }

  if (isEmpty) {
    section.appendChild(el('div', { className: 'meal-empty-hint', textContent: 'TAP TO COMPOSE' }));
    section.setAttribute('data-tappable', ''); // whole empty card is tappable
    section.addEventListener('click', () => onAdd(mealType, 'empty-card'));
  }

  return section;
}

// GDM mode: "28 / 30g carbs" against the meal's budget, plus the reading taken
// after it ("152 after" — warn colour when at/over target). gdm = { budget,
// reading: { value, high, low } | null, onReading }.
function renderMealGdmLine(foods, { budget, reading, onReading }) {
  const carbs = Math.round(foods.reduce((s, f) => s + (f.carbs || 0) * (f.servings || 1), 0));
  const over = budget > 0 && carbs > budget;
  const line = el('div', { className: 'meal-gdm', 'data-usage-el': 'meal-carb-budget' }, [
    el('span', { className: `meal-gdm__carbs${over ? ' is-over' : ''}` }, [
      el('b', { textContent: String(carbs) }),
      document.createTextNode(budget > 0 ? ` / ${budget}g carbs` : 'g carbs'),
    ]),
  ]);
  if (reading) {
    line.appendChild(el('button', {
      className: `meal-gdm__reading${reading.low ? ' is-low' : reading.high ? ' is-high' : reading.off ? ' is-off' : ''}`,
      type: 'button',
      title: 'Blood sugar after this meal',
      onClick: (e) => { e.stopPropagation(); onReading?.(reading); },
    }, [el('b', { textContent: String(reading.value) }), document.createTextNode(reading.low ? ' after \u00B7 low' : ' after')]));
  }
  return line;
}

// ── Weight Chart (simple SVG) ──

// series: [{ date, weight, trend }] (from store.getWeightSeries). The EMA trend
// is the signal (accent line); raw dailies are faint dots around it; the goal is
// a dashed line so progress toward it is visible at a glance.
export function renderWeightChart(series, goal = null) {
  if (!series || series.length < 2) {
    return el('div', { className: 'weight-chart-empty', textContent: 'Log at least 2 weights to see your trend.' });
  }

  const W = 320, H = 150, PAD_L = 28, PAD_R = 10, PAD_T = 12, PAD_B = 22;
  const vals = series.flatMap(e => [e.weight, e.trend]);
  if (goal != null) vals.push(goal);
  const min = Math.min(...vals) - 1;
  const max = Math.max(...vals) + 1;
  const range = max - min || 1;

  const xAt = i => PAD_L + (i / (series.length - 1)) * (W - PAD_L - PAD_R);
  const yAt = v => H - PAD_B - ((v - min) / range) * (H - PAD_T - PAD_B);

  const trendD = series.map((e, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(e.trend).toFixed(1)}`).join(' ');
  const dots = series.map(e => `<circle cx="${xAt(series.indexOf(e)).toFixed(1)}" cy="${yAt(e.weight).toFixed(1)}" r="2" fill="var(--ink-3)"><title>${e.date}: ${e.weight} lbs</title></circle>`).join('');
  const goalLine = goal != null
    ? `<line x1="${PAD_L}" y1="${yAt(goal).toFixed(1)}" x2="${W - PAD_R}" y2="${yAt(goal).toFixed(1)}" stroke="var(--ink-3)" stroke-width="1" stroke-dasharray="4 4"/>`
    : '';

  const firstDate = formatShortDate(series[0].date);
  const lastDate = formatShortDate(series[series.length - 1].date);
  const last = series[series.length - 1];

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'weight-chart');
  svg.innerHTML = `
    ${goalLine}
    ${dots}
    <path d="${trendD}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${xAt(series.length - 1).toFixed(1)}" cy="${yAt(last.trend).toFixed(1)}" r="3.5" fill="var(--accent)"/>
    <circle cx="${xAt(series.length - 1).toFixed(1)}" cy="${yAt(last.trend).toFixed(1)}" r="9" fill="var(--accent)" opacity="0.15"/>
    <text x="${PAD_L}" y="${H - 5}" class="chart-label">${firstDate}</text>
    <text x="${W - PAD_R}" y="${H - 5}" class="chart-label" text-anchor="end">${lastDate}</text>
    <text x="4" y="${PAD_T + 4}" class="chart-label">${max.toFixed(0)}</text>
    <text x="4" y="${H - PAD_B}" class="chart-label">${min.toFixed(0)}</text>
  `;
  return svg;
}

// ── Collapsible Section ──

export function collapsible(title, summary, content, { startOpen = true, usageSection = null } = {}) {
  const body = el('div', { className: `collapsible-body ${startOpen ? 'open' : ''}` }, [content]);

  // Chevron SVG
  const chevron = el('span', { className: 'collapsible-chevron' });
  chevron.appendChild(svgIcon('i-chevron-right', 16));

  const summaryEl = summary
    ? el('span', { className: 'collapsible-summary', textContent: summary })
    : null;

  const header = el('div', { className: 'collapsible-header' }, [
    el('h2', { textContent: title }),
    ...(summaryEl && !startOpen ? [summaryEl] : []),
    chevron,
  ]);

  const wrapper = el('div', { className: `collapsible ${startOpen ? 'open' : ''}` }, [header, body]);
  if (usageSection) wrapper.setAttribute('data-usage-section', usageSection);

  header.setAttribute('data-tappable', '');
  header.addEventListener('click', () => {
    const isOpen = wrapper.classList.toggle('open');
    body.classList.toggle('open', isOpen);
    if (summaryEl) {
      if (isOpen) summaryEl.remove();
      else header.insertBefore(summaryEl, chevron);
    }
  });

  return wrapper;
}

// ── Food Details Modal ──

export function renderFoodModal(food, goals, { onSave, onDelete } = {}) {
  const currentCals    = Math.round((food.calories    || 0) * (food.servings || 1));
  const currentProtein = Math.round((food.protein     || 0) * (food.servings || 1));
  const currentCarbs   = Math.round((food.carbs       || 0) * (food.servings || 1));
  const currentFat     = Math.round((food.fat         || 0) * (food.servings || 1));
  const currentSugars  = Math.round((food.addedSugars || 0) * (food.servings || 1));
  // Fiber: null means unknown (never coerced to 0), same as sodium. One decimal
  // since a serving is often only a few grams.
  const currentFiber   = (food.fiber === undefined || food.fiber === null)
    ? null
    : Math.round(food.fiber * (food.servings || 1) * 10) / 10;
  // Saturated fat: same rule as fiber — null = unknown, never coerced to 0.
  const currentSatFat  = (food.saturatedFat === undefined || food.saturatedFat === null)
    ? null
    : Math.round(food.saturatedFat * (food.servings || 1) * 10) / 10;
  // Sodium: null means genuinely unknown (never coerced to 0) — see the
  // "never fake a zero" guardrail in CLAUDE.md.
  const currentSodium  = (food.sodium === undefined || food.sodium === null)
    ? null
    : Math.round(food.sodium * (food.servings || 1));

  // Caffeine (nursing mode only): blank = unknown, never coerced to 0.
  const currentCaffeine = (food.caffeine === undefined || food.caffeine === null)
    ? null
    : Math.round(food.caffeine * (food.servings || 1));

  const getPercent = (val, goal) => goal > 0 ? Math.round((val / goal) * 100) : 0;
  const fiberGoal = goals.fiberGoal && goals.fiberGoal > 0 ? goals.fiberGoal : 30;
  const satFatGoal = goals.satFatGoal && goals.satFatGoal > 0 ? goals.satFatGoal : 20;

  const servLabel = formatServing(food);

  const modal = el('div', { className: 'food-modal' }, [
    el('div', { className: 'food-modal-header' }, [
      el('div', {}, [
        el('h2', { textContent: food.name }),
        el('span', { className: 'food-modal-serving', textContent: servLabel }),
      ]),
    ]),

    el('div', { className: 'food-modal-section' }, [
      el('label', { textContent: 'Quantity (servings)' }),
      el('input', {
        type: 'number',
        className: 'input-quantity',
        value: String(food.servings || 1),
        step: '0.5', min: '0.1',
      }),
    ]),

    el('div', { className: 'food-modal-section' }, [
      el('div', { className: 'nutrition-heading-row' }, [
        el('h3', { textContent: 'Nutritional Breakdown' }),
        el('span', {
          className: 'edit-nutrition-link',
          textContent: 'Edit nutrition',
          onClick: () => enterEditMode(),
        }),
      ]),
      el('div', { className: 'nutrition-breakdown' }, [
        el('div', { className: 'nutrition-row' }, [
          el('span', { textContent: 'Calories' }),
          el('span', { className: 'nutrition-value', textContent: `${currentCals} / ${goals.calories} (${getPercent(currentCals, goals.calories)}%)` }),
        ]),
        el('div', { className: 'nutrition-row' }, [
          el('span', { textContent: 'Protein' }),
          el('span', { className: 'nutrition-value', textContent: `${currentProtein}g / ${goals.protein}g (${getPercent(currentProtein, goals.protein)}%)` }),
        ]),
        el('div', { className: 'nutrition-row' }, [
          el('span', { textContent: 'Carbs' }),
          el('span', { className: 'nutrition-value', textContent: `${currentCarbs}g / ${goals.carbs}g (${getPercent(currentCarbs, goals.carbs)}%)` }),
        ]),
        el('div', { className: 'nutrition-row' }, [
          el('span', { textContent: 'Fat' }),
          el('span', { className: 'nutrition-value', textContent: `${currentFat}g / ${goals.fat}g (${getPercent(currentFat, goals.fat)}%)` }),
        ]),
        el('div', { className: 'nutrition-row' }, [
          el('span', { textContent: 'Saturated fat' }),
          el('span', {
            className: 'nutrition-value',
            textContent: currentSatFat != null
              ? `${currentSatFat}g / ${satFatGoal}g (${getPercent(currentSatFat, satFatGoal)}%)`
              : 'Unknown \u2014 tap Edit nutrition to add',
          }),
        ]),
        el('div', { className: 'nutrition-row' }, [
          el('span', { textContent: 'Fiber' }),
          el('span', {
            className: 'nutrition-value',
            textContent: currentFiber != null
              ? `${currentFiber}g / ${fiberGoal}g (${getPercent(currentFiber, fiberGoal)}%)`
              : 'Unknown — tap Edit nutrition to add',
          }),
        ]),
        ...(goals.addedSugars && goals.addedSugars > 0 ? [
          el('div', { className: 'nutrition-row' }, [
            el('span', { textContent: 'Added Sugar' }),
            el('span', { className: 'nutrition-value', textContent: `${currentSugars}g / ${goals.addedSugars}g (${getPercent(currentSugars, goals.addedSugars)}%)` }),
          ]),
        ] : []),
        ...(goals.sodiumGoal && goals.sodiumGoal > 0 ? [
          el('div', { className: 'nutrition-row' }, [
            el('span', { textContent: 'Sodium' }),
            el('span', {
              className: 'nutrition-value',
              textContent: currentSodium != null
                ? `${currentSodium}mg / ${goals.sodiumGoal}mg (${getPercent(currentSodium, goals.sodiumGoal)}%)`
                : 'Unknown — tap Edit nutrition to add',
            }),
          ]),
        ] : []),
        ...(goals.nursing ? [
          el('div', { className: 'nutrition-row' }, [
            el('span', { textContent: 'Caffeine' }),
            el('span', { className: 'nutrition-value', textContent: currentCaffeine != null ? `${currentCaffeine}mg` : 'None listed' }),
          ]),
        ] : []),
      ]),
    ]),

    el('div', { className: 'food-modal-actions' }, [
      el('button', {
        className: 'btn-primary btn-save',
        textContent: 'Save',
        onClick: () => {
          const quantityInput = modal.querySelector('.input-quantity');
          const newServings = parseFloat(quantityInput.value) || 1;
          let nutritionEdits = null;
          if (modal.dataset.editMode === '1') {
            const calsInput    = modal.querySelector('.nutrition-edit-calories');
            const proteinInput = modal.querySelector('.nutrition-edit-protein');
            const carbsInput   = modal.querySelector('.nutrition-edit-carbs');
            const fatInput     = modal.querySelector('.nutrition-edit-fat');
            const fiberInput   = modal.querySelector('.nutrition-edit-fiber');
            const satFatInput  = modal.querySelector('.nutrition-edit-satfat');
            const sugarsInput  = modal.querySelector('.nutrition-edit-sugars');
            const sodiumInput  = modal.querySelector('.nutrition-edit-sodium');
            const caffeineInput = modal.querySelector('.nutrition-edit-caffeine');
            const saveCheckbox = modal.querySelector('.save-correction-checkbox');
            nutritionEdits = {
              calories: parseFloat(calsInput.value)    || 0,
              protein:  parseFloat(proteinInput.value) || 0,
              carbs:    parseFloat(carbsInput.value)   || 0,
              fat:      parseFloat(fatInput.value)     || 0,
              saveToMyFoods: saveCheckbox?.checked ?? true,
            };
            // Blank fiber stays unknown rather than being saved as 0.
            if (fiberInput && fiberInput.value.trim() !== '') nutritionEdits.fiber = parseFloat(fiberInput.value) || 0;
            // Blank saturated fat stays unknown rather than being saved as 0.
            if (satFatInput && satFatInput.value.trim() !== '') nutritionEdits.saturatedFat = parseFloat(satFatInput.value) || 0;
            if (sugarsInput) nutritionEdits.addedSugars = parseFloat(sugarsInput.value) || 0;
            // Blank sodium stays unknown rather than being saved as 0 (mirrors fiber).
            if (sodiumInput && sodiumInput.value.trim() !== '') nutritionEdits.sodium = parseFloat(sodiumInput.value) || 0;
            if (caffeineInput && caffeineInput.value.trim() !== '') nutritionEdits.caffeine = parseFloat(caffeineInput.value) || 0;
          }
          onSave?.(newServings, nutritionEdits);
        },
      }),
      el('button', {
        className: 'btn-delete',
        textContent: 'Delete',
        onClick: () => {
          if (window.confirm(`Are you sure you want to delete "${food.name}"?`)) {
            onDelete?.();
          }
        },
      }),
    ]),
  ]);

  function enterEditMode() {
    modal.dataset.editMode = '1';
    const editLink = modal.querySelector('.edit-nutrition-link');
    if (editLink) editLink.style.display = 'none';

    const rows = modal.querySelectorAll('.nutrition-row');
    const nutrients = [
      { cls: 'nutrition-edit-calories', val: currentCals,    unit: '' },
      { cls: 'nutrition-edit-protein',  val: currentProtein, unit: 'g' },
      { cls: 'nutrition-edit-carbs',    val: currentCarbs,   unit: 'g' },
      { cls: 'nutrition-edit-fat',      val: currentFat,     unit: 'g' },
      { cls: 'nutrition-edit-satfat',   val: currentSatFat ?? '', unit: 'g', step: '0.1' },
      { cls: 'nutrition-edit-fiber',    val: currentFiber ?? '', unit: 'g', step: '0.1' },
      ...(goals.addedSugars && goals.addedSugars > 0
        ? [{ cls: 'nutrition-edit-sugars', val: currentSugars, unit: 'g' }]
        : []),
      ...(goals.sodiumGoal && goals.sodiumGoal > 0
        ? [{ cls: 'nutrition-edit-sodium', val: currentSodium ?? '', unit: 'mg' }]
        : []),
      ...(goals.nursing ? [{ cls: 'nutrition-edit-caffeine', val: currentCaffeine ?? '', unit: 'mg' }] : []),
    ];

    rows.forEach((row, i) => {
      const valueSpan = row.querySelector('.nutrition-value');
      if (!valueSpan || !nutrients[i]) return;
      const { cls, val, unit, step } = nutrients[i];
      const input = el('input', {
        type: 'number',
        className: `nutrition-row-input ${cls}`,
        value: String(val), min: '0', step: step || '1',
      });
      const unitSpan = unit ? el('span', { className: 'nutrition-edit-unit', textContent: unit }) : null;
      const wrapper = el('div', { className: 'nutrition-edit-cell' }, unitSpan ? [input, unitSpan] : [input]);
      valueSpan.replaceWith(wrapper);
    });

    const saveCheckbox = el('input', { type: 'checkbox', className: 'save-correction-checkbox' });
    saveCheckbox.checked = true;
    const checkboxLabel = el('label', { className: 'save-correction-label' }, [
      saveCheckbox,
      el('span', { textContent: 'Save to My Foods so future searches use this version' }),
    ]);
    modal.querySelector('.nutrition-breakdown').after(checkboxLabel);
  }

  return modal;
}

// ── Water Chip (action-row version) ──
// Returns the chip element that fits inside the .action-row

export function renderWaterChip(water, { onAdd, onSet, goalText = '/8 gl' } = {}) {
  const chip = el('div', { className: 'water-chip', 'data-tappable': '' }); // pointer handlers below

  // Left: icon + label + value
  const iconEl = el('span', {});
  iconEl.appendChild(svgIcon('i-water', 18));

  const infoEl = el('div', { className: 'water-chip__info' });
  infoEl.appendChild(el('div', { className: 'water-chip__label', textContent: 'WATER' }));

  const valueEl = el('div', { className: 'water-chip__value' });
  const boldEl = el('b', { textContent: String(water) });
  valueEl.appendChild(boldEl);
  valueEl.appendChild(el('span', { textContent: goalText }));
  infoEl.appendChild(valueEl);

  // Plus ghost button
  const plusBtn = el('button', { className: 'round-ghost', type: 'button' });
  plusBtn.appendChild(svgIcon('i-plus', 12));

  chip.appendChild(iconEl);
  chip.appendChild(infoEl);
  chip.appendChild(plusBtn);

  // Hold-to-decrement, tap-to-add (same as before, adapted for new structure)
  const HOLD_MS = 500;
  const TICK_MS = 200;
  let holdTimer = null;
  let tickInterval = null;
  let inHold = false;
  let displayed = water;

  function cleanup() {
    if (holdTimer)    { clearTimeout(holdTimer);    holdTimer   = null; }
    if (tickInterval) { clearInterval(tickInterval); tickInterval = null; }
  }

  function updateDisplay(n) {
    boldEl.textContent = String(n);
    // pulse animation
    boldEl.classList.add('pulse');
    setTimeout(() => boldEl.classList.remove('pulse'), 150);
  }

  chip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    chip.setPointerCapture?.(e.pointerId);
    inHold   = false;
    displayed = water;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      inHold    = true;
      if (navigator.vibrate) navigator.vibrate(10);
      tickInterval = setInterval(() => {
        if (displayed > 0) {
          displayed -= 1;
          updateDisplay(displayed);
        } else {
          clearInterval(tickInterval);
          tickInterval = null;
        }
      }, TICK_MS);
    }, HOLD_MS);
  });

  chip.addEventListener('pointerup', (e) => {
    chip.releasePointerCapture?.(e.pointerId);
    if (inHold) {
      cleanup();
      inHold = false;
      if (displayed !== water) onSet?.(displayed);
    } else {
      cleanup();
      onAdd?.();
    }
  });

  chip.addEventListener('pointercancel', () => {
    cleanup();
    if (inHold && displayed !== water) onSet?.(displayed);
    inHold = false;
  });

  return chip;
}

// ── Helpers ──

export function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// "258 cal · 48p · 0c · 5f" — per-serving values can be long fractions (an
// edited food stores total ÷ servings), so they're always rounded for display.
export function formatMacroLine(food) {
  const r = (v) => Math.round(Number(v) || 0);
  return `${r(food.calories)} cal · ${r(food.protein)}p · ${r(food.carbs)}c · ${r(food.fat)}f`;
}

export function formatServing(food) {
  const size = food.servingSize;
  const unit = (food.servingUnit || '').trim();
  const sizeStr = size === 0 || size == null || size === '' ? '' : String(size);
  if (!sizeStr && !unit) return '';
  if (!sizeStr) return unit;
  if (!unit) return sizeStr;
  if (Number(size) === 1 && /^\d/.test(unit)) return unit;
  return `${sizeStr} ${unit}`;
}

export function formatDate(dateStr) {
  const d = new Date(dateStr + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function formatShortDate(dateStr) {
  const d = new Date(dateStr + 'T12:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function shiftDate(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
