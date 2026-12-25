// compare.js — the "Today so far / Last 7 days" card on Trends
//
// Answers two questions: how does today compare with the 7 days before it, and
// how do those 7 days compare with the 3 weeks before them — each also against
// the user's targets. `buildCompareContext` reads the store; everything else is
// pure (tests/compare.test.js). Rendering is ui.renderCompareCard.
//
// Honesty rules:
// - Both halves use the same "last 7 days", ending YESTERDAY: today is unfinished.
// - Today is matched by MEAL, not by clock. Older foods have no `eatenAt`, and
//   newer ones store when they were logged, not when they were eaten.
// - An unlogged or one-meal day is left out of an average, never a zero.
// - Unknown sodium / fiber stays unknown: such a day is left out of that
//   nutrient's average, and an incomplete today makes no claim.
// - `state` (colour) only ever means the target; `say` (words) only ever means
//   the user's own usual. Mixing the two is what would make the card noisy.

import * as store from './store.js';
import * as glu from './glucose.js';
import { shiftDate, todayStr } from './ui.js';

const MAIN_MEALS = ['breakfast', 'lunch', 'dinner'];
export const MEALS = [...MAIN_MEALS, 'snacks'];
export const WEEKS = 4;               // the last 7 days + 3 weeks before
export const MIN_MEALS = 2;           // meals logged before a day counts
export const MIN_WEEK_DAYS = 4;       // counted days before a week gets an average
export const MIN_USUAL_DAYS = 3;      // matching days before today has a "usual"
export const MIN_WEEK_READINGS = 10;  // blood sugar readings before a week gets a %
const SAME = 0.1;                     // a change under 10% is "Similar"
const SAME_POINTS = 5;                // …or under 5 points for readings in range
const CAL_BAND = 0.05;                // Standard: calories within 5% of target are met

// ── Context (reads the store) ──

export function buildCompareContext(today = todayStr()) {
  const goals = store.getGoals();
  const dayAt = (date, perMeal) => {
    const day = store.getDay(date);
    const logged = MEALS.filter(m => ((day.meals || {})[m] || []).length > 0);
    return {
      date,
      water: day.water || 0,
      logged,
      totals: logged.length ? store.getDayTotals(date) : null,
      byMeal: perMeal ? Object.fromEntries(logged.map(m => [m, store.getDayTotals(date, [m])])) : null,
    };
  };
  // Oldest week first; each week oldest day first. The last one ends yesterday.
  const weeks = [];
  for (let w = WEEKS - 1; w >= 0; w--) {
    const days = [];
    for (let d = 7; d >= 1; d--) days.push(dayAt(shiftDate(today, -(w * 7 + d)), w === 0));
    weeks.push(days);
  }
  const gdm = !goals.nursing && !!goals.gdm;
  const targets = gdm ? store.getGlucoseTargets() : null;
  const first = weeks[0][0].date;
  return {
    goals,
    today: dayAt(today, false),
    weeks,
    readings: gdm ? store.getGlucoseReadings()
      .map(r => ({ ...r, date: glu.dateKeyForTs(r.ts) }))
      .filter(r => r.date >= first)
      .map(r => glu.timeReading(r, store.getDay, targets)) : [],
    glucoseTargets: targets,
  };
}

// ── What each mode compares ──

const pos = (v, fallback) => (v > 0 ? v : fallback);

// kind: 'build' (reach it), 'under' (stay below it), 'near' (land on it), or
// null for a plain fact with no target.
function nutrientsFor(goals) {
  const protein = { key: 'protein', label: 'Protein', unit: 'g', kind: 'build' };
  const fiber = { key: 'fiber', label: 'Fiber', unit: 'g', kind: 'build', target: pos(goals.fiberGoal, 30), incomplete: 'fiberIncomplete' };
  if (goals.nursing) {
    return [
      // A floor: reaching it is good, going past it is never flagged.
      { key: 'calories', label: 'Calories', unit: '', kind: 'build', target: pos(goals.calories, 2400), step: 10 },
      { ...protein, target: pos(goals.protein, 90) },
      { key: 'water', label: 'Water', unit: 'cups', kind: 'build', target: pos(goals.waterGoal, 12), weekOnly: true },
    ];
  }
  if (goals.gdm) {
    return [
      // No daily carb target on purpose: budgets are per meal (and shown on the
      // meal cards), and a daily limit could push toward eating too few.
      { key: 'carbs', label: 'Carbs', unit: 'g', kind: null, target: null },
      { ...protein, target: pos(goals.protein, 90) },
      fiber,
    ];
  }
  return [
    { key: 'calories', label: 'Calories', unit: '', kind: 'near', target: pos(goals.calories, 2000), step: 10 },
    { ...protein, target: pos(goals.protein, 150) },
    fiber,
    { key: 'sodium', label: 'Sodium', unit: 'mg', kind: 'under', target: pos(goals.sodiumGoal, 2300), step: 10, incomplete: 'sodiumIncomplete' },
  ];
}

// ── Helpers ──

const mean = (arr) => arr.reduce((s, x) => s + x, 0) / arr.length;
const counts = (day) => day.logged.length >= MIN_MEALS;

// 'met' (green) | 'over' (amber) | '' (grey). An unfinished day can't have kept
// under a limit or landed on a number yet, so those stay grey until passed.
export function targetState(value, def, { finished }) {
  if (value === null || !def.target) return '';
  if (def.kind === 'build') return value >= def.target ? 'met' : '';
  if (def.kind === 'under') return value > def.target ? 'over' : finished ? 'met' : '';
  if (def.kind === 'near') {
    if (value > def.target * (1 + CAL_BAND)) return 'over';
    return finished && value >= def.target * (1 - CAL_BAND) ? 'met' : '';
  }
  return '';
}

// "14 more" / "370 less" / "Similar". No unit: it already sits by the value.
export function sayChange(value, usual, step = 1) {
  const diff = value - usual;
  const shown = Math.round(Math.abs(diff) / step) * step;
  if (shown === 0 || Math.abs(diff) < usual * SAME) return 'Similar';
  return `${shown.toLocaleString('en-US')} ${diff > 0 ? 'more' : 'less'}`;
}

function listWords(words) {
  if (words.length < 2) return words[0] || '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Today so far ──

// Returns { meals, rows, hasUsual, note } or null when nothing is logged today.
export function compareToday(ctx) {
  const { today, goals } = ctx;
  if (!today.logged.length) return null;
  const week = ctx.weeks[ctx.weeks.length - 1];

  // Once dinner is in, the whole day is compared with whole days. Before that,
  // only the meals logged today. Snacks aren't required of a past day — not
  // having one is normal, and is a real zero for that meal.
  const whole = today.logged.includes('dinner') && counts(today);
  const mains = today.logged.filter(m => MAIN_MEALS.includes(m));
  const required = mains.length ? mains : today.logged;
  const matches = whole
    ? week.filter(counts).map(d => [d.totals])
    : week.filter(d => required.every(m => d.logged.includes(m)))
      .map(d => today.logged.filter(m => d.byMeal[m]).map(m => d.byMeal[m]));

  const noUsual = [];
  const rows = nutrientsFor(goals).filter(def => !def.weekOnly).map(def => {
    const usable = matches.filter(parts => !def.incomplete || !parts.some(t => t[def.incomplete]));
    const usual = usable.length >= MIN_USUAL_DAYS
      ? mean(usable.map(parts => parts.reduce((s, t) => s + (t[def.key] || 0), 0)))
      : null;
    const approx = !!(def.incomplete && today.totals[def.incomplete]);
    const value = Math.round(today.totals[def.key] || 0);
    if (usual === null) noUsual.push(def.label.toLowerCase());
    return {
      key: def.key, label: def.label, unit: def.unit, target: def.target,
      value, approx, usual,
      state: targetState(value, def, { finished: false }),
      say: approx ? 'Incomplete' : usual === null ? '' : sayChange(value, usual, def.step),
    };
  });

  const hasUsual = rows.some(r => r.usual !== null);
  let note = '';
  if (!hasUsual) note = 'Too few past days with these meals to show your usual yet.';
  else if (noUsual.length) note = `No usual for ${listWords(noUsual)} yet: too many past foods are missing a value.`;
  return { meals: whole ? 'Whole day' : capital(listWords(today.logged)), rows, hasUsual, note };
}

// ── Last 7 days ──

// Averages for one nutrient, oldest week first: { avg, values } or null.
function weekAverages(ctx, def) {
  return ctx.weeks.map(week => {
    let days = week.filter(counts);
    // No water on a day most likely means it wasn't tracked, not that none was drunk.
    if (def.key === 'water') days = days.filter(d => d.water > 0);
    if (def.incomplete) days = days.filter(d => !d.totals[def.incomplete]);
    if (days.length < MIN_WEEK_DAYS) return null;
    const values = days.map(d => (def.key === 'water' ? d.water : d.totals[def.key] || 0));
    return { avg: mean(values), values };
  });
}

function readingWeeks(ctx) {
  return ctx.weeks.map(week => {
    const dates = new Set(week.map(d => d.date));
    // A normal number away from her test time is neither in range nor out of it.
    const own = ctx.readings.filter(r => dates.has(r.date) && glu.statusOf(r, ctx.glucoseTargets) !== 'off');
    if (own.length < MIN_WEEK_READINGS) return null;
    const values = own.map(r => (glu.isInRange(r, ctx.glucoseTargets) ? 100 : 0));
    return { avg: mean(values), values };
  });
}

function weekRow(def, weeks, sayFn) {
  const now = weeks[weeks.length - 1];
  const before = weeks.slice(0, -1).filter(Boolean);
  const value = now ? Math.round(now.avg) : null;
  let say = '';
  if (!now) say = 'Incomplete';
  else if (before.length) say = sayFn(now.avg, mean(before.flatMap(w => w.values)));
  return {
    key: def.key, label: def.label, unit: def.unit, target: def.target || null,
    value, weeks: weeks.map(w => (w ? w.avg : null)),
    state: targetState(value, def, { finished: true }),
    say,
  };
}

// Returns { rows, versus, note } or null when there is nothing to show.
// `rows` is empty when some days are logged but too few to average.
export function compareWeeks(ctx) {
  const { goals } = ctx;
  const week = ctx.weeks[ctx.weeks.length - 1];
  const counted = week.filter(counts).length;
  const partial = week.filter(d => d.logged.length > 0).length - counted;
  const rows = [];
  const notes = [];

  if (goals.gdm && !goals.nursing) {
    const weeks = readingWeeks(ctx);
    // No target line: how many readings should be in range is for her care team.
    if (weeks[weeks.length - 1]) {
      rows.push(weekRow({ key: 'inRange', label: 'In range', unit: '%', kind: null }, weeks, (now, was) => {
        const diff = Math.round(now) - Math.round(was);
        return Math.abs(diff) < SAME_POINTS ? 'Similar' : `${Math.abs(diff)} pts ${diff > 0 ? 'up' : 'down'}`;
      }));
      notes.push(`In range is from ${weeks[weeks.length - 1].values.length} readings.`);
    }
  }

  if (counted >= MIN_WEEK_DAYS) {
    const gaps = [];
    for (const def of nutrientsFor(goals)) {
      const weeks = weekAverages(ctx, def);
      // Water nobody tracks isn't worth a row; unknown sodium or fiber is.
      if (def.key === 'water' && !weeks[weeks.length - 1]) continue;
      rows.push(weekRow(def, weeks, (now, was) => sayChange(now, was, def.step)));
      const used = weeks[weeks.length - 1] ? weeks[weeks.length - 1].values.length : 0;
      if (def.incomplete && used < counted) gaps.push({ label: def.label, used });
    }
    notes.unshift(`${counted} of 7 days logged.`);
    if (partial) notes.splice(1, 0, `${partial} more had only one meal, so ${partial === 1 ? 'it is' : 'they are'} left out.`);
    for (const g of gaps) {
      notes.push(g.used >= MIN_WEEK_DAYS
        ? `${g.label} uses the ${g.used} days where every food had a value.`
        : `${g.label} needs ${MIN_WEEK_DAYS} days where every food has a value.`);
    }
  } else if (counted + partial > 0) {
    notes.unshift(`${counted} of 7 days have two or more meals logged. An average needs ${MIN_WEEK_DAYS}.`);
  }

  if (!rows.length && !notes.length) return null;
  const earlier = rows.map(r => r.weeks.slice(0, -1).filter(w => w !== null).length);
  const most = Math.max(0, ...earlier);
  if (rows.length && most > 0 && earlier.some(n => n < WEEKS - 1)) notes.push('A flat bar is a week with too little logged.');
  if (rows.length && most === 0) notes.push('Earlier weeks will show here as you log.');
  return {
    rows,
    versus: most === 0 ? '' : most === WEEKS - 1 ? `vs ${WEEKS - 1} weeks before` : 'vs earlier weeks',
    note: notes.join(' '),
  };
}

// ── The card ──

// { today, week } — or { starter } when there is nothing honest to compare yet.
export function getComparison(ctx) {
  const today = compareToday(ctx);
  const week = compareWeeks(ctx);
  const weekReady = !!(week && week.rows.length);
  if (!weekReady && !(today && today.hasUsual)) {
    const done = ctx.weeks[ctx.weeks.length - 1].filter(counts).length;
    return { today: null, week: null, starter: `This starts once ${MIN_WEEK_DAYS} of your last 7 days have two or more meals logged. So far: ${done}.` };
  }
  return { today, week, starter: null };
}
