// opportunity.js — the "opportunity statement" engine
//
// Surfaces ONE ranked, actionable insight across the week's food over a
// rolling window (default trailing 7 days — deliberately wider than a single
// day). Reads from the `store` facade but the ranking logic is pure
// (`rankOpportunities(context)`) so it can be tested in isolation.

import * as store from './store.js';

// ── Context assembly ──

function ymd(dateObj) {
  return dateObj.toISOString().split('T')[0];
}

function shift(dateStr, days) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + days);
  return ymd(d);
}

// Build the analysis context for a window ending on `today`.
export function buildContext(today = store.todayStr ? store.todayStr() : ymd(new Date()), windowDays = 7) {
  const goals = store.getGoals();

  const dayAt = (dateStr) => {
    const totals = store.getDayTotals(dateStr);
    return { date: dateStr, totals, hasFood: (totals.calories || 0) > 0, water: store.getWater(dateStr) };
  };

  const days = [];
  for (let i = windowDays - 1; i >= 0; i--) days.push(dayAt(shift(today, -i)));
  const prior = [];
  for (let i = windowDays * 2 - 1; i >= windowDays; i--) prior.push(dayAt(shift(today, -i)));

  return { today, windowDays, goals, days, prior };
}

// ── Helpers ──

function avg(arr) {
  const v = arr.filter(x => typeof x === 'number' && isFinite(x));
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}

function pct(from, to) {
  if (!from) return null;
  return Math.round(((to - from) / from) * 100);
}

// ── Detectors ── each returns an insight object or null.
// Insight: { id, domain, severity(0-1), tone, eyebrow, headline, sub,
//            series?: { values:[], labels:[], highlight:[bool], unit } }

const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function seriesFrom(days, pick, highlightFn, unit) {
  return {
    values: days.map(d => pick(d) ?? 0),
    labels: days.map(d => DAY_LABELS[new Date(d.date + 'T12:00:00').getDay()]),
    highlight: days.map(d => !!highlightFn(d)),
    unit,
  };
}

function detectCaloriesOver(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 3) return null;
  const goal = ctx.goals.calories || 2000;
  const over = logged.filter(d => d.totals.calories > goal).length;
  if (over < 4) return null;
  return {
    id: 'calories-over',
    domain: 'food',
    severity: Math.min(0.85, 0.3 + (over / logged.length) * 0.5),
    tone: 'warn',
    eyebrow: `OPPORTUNITY · LAST ${ctx.windowDays} DAYS`,
    headline: `Over your target ${over} of ${logged.length} days`,
    sub: `Small consistent overages add up. Trimming the largest meal a little goes further than skipping one.`,
    series: seriesFrom(ctx.days, d => d.totals.calories, d => d.hasFood && d.totals.calories > goal, 'cal'),
  };
}

function detectProteinShort(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 3) return null;
  const goal = ctx.goals.protein || 150;
  const under = logged.filter(d => (d.totals.protein || 0) < goal).length;
  if (under < 4) return null;
  return {
    id: 'protein-short',
    domain: 'food',
    severity: Math.min(0.75, 0.2 + (under / logged.length) * 0.45),
    tone: 'warn',
    eyebrow: `OPPORTUNITY · LAST ${ctx.windowDays} DAYS`,
    headline: `Protein fell short ${under} of ${logged.length} days`,
    sub: ctx.goals.nursing
      ? 'Adding a protein source to each meal is the simplest lift.'
      : `Adding a protein source to each meal keeps you fuller and protects muscle while losing.`,
    series: seriesFrom(ctx.days, d => d.totals.protein, d => d.hasFood && (d.totals.protein || 0) >= goal, 'g'),
  };
}

// Fiber is a BUILD-TOWARD nutrient: encouraging, non-nagging framing, and a
// general-wellness (DASH-style) note — never a medical claim. Only days with
// fully KNOWN fiber count (a logged day where any food has unknown fiber is
// skipped rather than guessed at — an unknown is not a zero), and we need at
// least MIN_FIBER_KNOWN_DAYS of them before saying anything.
const MIN_FIBER_KNOWN_DAYS = 4;
function detectLowFiberWeek(ctx) {
  const known = ctx.days.filter(d => d.hasFood && !d.totals.fiberIncomplete);
  if (known.length < MIN_FIBER_KNOWN_DAYS) return null;
  const goal = ctx.goals.fiberGoal || 30;
  const under = known.filter(d => (d.totals.fiber || 0) < goal).length;
  if (under < 4) return null;
  return {
    id: 'fiber-low-week',
    domain: 'food',
    severity: Math.min(0.7, 0.2 + (under / known.length) * 0.4),
    tone: 'warn',
    eyebrow: `OPPORTUNITY \u00B7 LAST ${ctx.windowDays} DAYS`,
    headline: `Fiber came in under target ${under} of the last ${ctx.windowDays} days`,
    sub: `Beans, lentils, oats, and berries are the easiest lifts \u2014 and fiber steadies both blood sugar and blood pressure.`,
    series: seriesFrom(ctx.days, d => d.totals.fiber, d => d.hasFood && !d.totals.fiberIncomplete && (d.totals.fiber || 0) < goal, 'g'),
  };
}

// Sodium is tracked as behavioral context for a DASH-adjacent eating pattern —
// plain, non-clinical framing, never a medical claim (no "this will lower
// your blood pressure"). A day only counts toward "over" using KNOWN sodium
// (totals.sodium sums only logged items with a value); a day with no sodium
// data at all just won't fire here rather than being guessed at.
// Potassium is the counterweight to sodium — it helps the kidneys clear sodium
// and relaxes vessel walls, lowering BP. We don't TRACK potassium (its data
// coverage, esp. for packaged/restaurant foods, is too sparse to total honestly),
// so instead we surface a few genuinely potassium-rich WHOLE foods (reliable USDA
// values) as guidance when sodium is high — the moment it matters most.
// `sodium` is mg for the portion named, so a test can keep salty picks off this
// card. Portion and preparation matter: canned white beans carry ~445mg of sodium.
export const POTASSIUM_RICH = [
  { text: 'a baked potato with skin (~925mg)', sodium: 17 },
  { text: '½ cup white beans cooked without salt (~500mg)', sodium: 5 },
  { text: '½ an avocado (~485mg)', sodium: 7 },
];

// Protein foods safe to name on a high-sodium card. `sodium` is mg per serving
// (USDA FoodData Central). Cottage cheese was here until Dec 2026: 700-900mg a cup.
export const LOW_SODIUM_PROTEINS = [
  { text: 'plain Greek yogurt', sodium: 82 },            // 1 cup
  { text: 'unsalted edamame', sodium: 12 },              // ½ cup
  { text: 'lentils cooked without salt', sodium: 4 },    // 1 cup
  { text: 'plain roasted chicken', sodium: 126 },        // 6 oz breast; rotisserie is ~560
];

function detectHighSodiumWeek(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 3) return null;
  const goal = ctx.goals.sodiumGoal || 2300;
  const over = logged.filter(d => (d.totals.sodium || 0) > goal).length;
  if (over < 4) return null;
  const adds = POTASSIUM_RICH.map(f => f.text).join(', ');
  return {
    id: 'sodium-high-week',
    domain: 'food',
    severity: Math.min(0.85, 0.3 + (over / logged.length) * 0.5),
    tone: 'warn',
    eyebrow: `OPPORTUNITY · LAST ${ctx.windowDays} DAYS`,
    headline: `Sodium ran over target ${over} of ${logged.length} days`,
    sub: `Sauces, cured meats, and packaged snacks are the usual levers. Potassium also helps your body clear sodium — easy adds: ${adds}.`,
    series: seriesFrom(ctx.days, d => d.totals.sodium, d => d.hasFood && (d.totals.sodium || 0) > goal, 'mg'),
  };
}

// Cross-signal: protein-short AND sodium-high on the same days. The pattern
// worth naming is that salty convenience foods often crowd out protein
// instead of adding it — so a plain protein source eaten IN PLACE OF one can help
// with both (added on top, it does nothing for sodium). Ranks as the top (cross-signal) insight.
function detectSodiumProteinCross(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 4) return null;
  const proteinGoal = ctx.goals.protein || 150;
  const sodiumGoal = ctx.goals.sodiumGoal || 2300;
  const proteinShort = logged.filter(d => (d.totals.protein || 0) < proteinGoal).length;
  const sodiumHigh = logged.filter(d => (d.totals.sodium || 0) > sodiumGoal).length;
  const both = logged.filter(d => (d.totals.protein || 0) < proteinGoal && (d.totals.sodium || 0) > sodiumGoal).length;
  // Require the underlying trend on both sides, not just incidental overlap.
  if (proteinShort < 4 || sodiumHigh < 3 || both < 3) return null;

  const names = LOW_SODIUM_PROTEINS.map(f => f.text);
  const proteins = `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
  return {
    id: 'sodium-protein-cross',
    domain: 'cross',
    severity: Math.min(0.95, 0.55 + (both / logged.length) * 0.4),
    tone: 'warn',
    eyebrow: 'OPPORTUNITY · YOUR PATTERN',
    headline: `Protein-short and sodium-high together on ${both} of the last ${logged.length} days`,
    sub: `Having ${proteins} in place of something salty can help with both.`,
    series: seriesFrom(ctx.days, d => d.totals.sodium, d => (d.totals.protein || 0) < proteinGoal && (d.totals.sodium || 0) > sodiumGoal, 'mg'),
  };
}

// Positive fallback — nothing pressing. Celebrate the strongest streak so the
// card is never empty and never nags without cause.
function detectPositive(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  const goal = ctx.goals.protein || 150;
  const proteinHits = logged.filter(d => (d.totals.protein || 0) >= goal).length;

  if (proteinHits >= 5) {
    return {
      id: 'good-protein', domain: 'food', severity: 0.1, tone: 'good',
      eyebrow: `NICE WORK · LAST ${ctx.windowDays} DAYS`,
      headline: `Protein on point ${proteinHits} of ${logged.length} days`,
      sub: 'Strong, consistent week. Keep it rolling.',
      series: seriesFrom(ctx.days, d => d.totals.protein, d => d.hasFood && (d.totals.protein || 0) >= goal, 'g'),
    };
  }
  return {
    id: 'keep-going', domain: 'food', severity: 0.05, tone: 'neutral',
    eyebrow: `THIS WEEK · LAST ${ctx.windowDays} DAYS`,
    headline: 'Keep logging to unlock insights',
    sub: 'A few more days of food data sharpens your weekly opportunity.',
    series: null,
  };
}

// ── Nursing mode ──
// Calories are a FLOOR: the thing worth naming is running short, never running
// over. Plain wellness framing, no medical claims — targets are the user's own
// (the Goals page points her to her provider's numbers).
const FLOOR_SHORT = 0.85; // a day under 85% of the floor counts as short

function detectUnderFloor(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 3) return null;
  const floor = ctx.goals.calories || 0;
  if (!floor) return null;
  const short = logged.filter(d => d.totals.calories < floor * FLOOR_SHORT);
  if (short.length < 3) return null;
  const gap = Math.round(avg(short.map(d => floor - d.totals.calories)) / 10) * 10;
  return {
    id: 'under-floor',
    domain: 'food',
    severity: Math.min(0.95, 0.5 + (short.length / logged.length) * 0.45),
    tone: 'warn',
    eyebrow: `OPPORTUNITY \u00B7 LAST ${ctx.windowDays} DAYS`,
    headline: `Under your calorie floor ${short.length} of ${logged.length} logged days`,
    sub: `About ${gap} short on those days. A regular extra snack is the easiest way to close it \u2014 or check nothing went unlogged.`,
    series: seriesFrom(ctx.days, d => d.totals.calories, d => d.hasFood && d.totals.calories < floor * FLOOR_SHORT, 'cal'),
  };
}

function detectLowWaterWeek(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 3) return null;
  // Only for someone who actually tracks water — never nag about an unused feature.
  if (!logged.some(d => d.water > 0)) return null;
  const goal = ctx.goals.waterGoal > 0 ? ctx.goals.waterGoal : 12;
  const low = logged.filter(d => d.water < goal * 0.75).length;
  if (low < 4) return null;
  return {
    id: 'water-low-week',
    domain: 'food',
    severity: Math.min(0.7, 0.25 + (low / logged.length) * 0.4),
    tone: 'warn',
    eyebrow: `OPPORTUNITY \u00B7 LAST ${ctx.windowDays} DAYS`,
    headline: `Water came in low ${low} of ${logged.length} days`,
    sub: 'Keeping a glass wherever you usually nurse makes it automatic.',
    series: seriesFrom(ctx.days, d => d.water, d => d.hasFood && d.water < goal * 0.75, 'cups'),
  };
}

function detectCaffeineOver(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  if (logged.length < 3) return null;
  const goal = ctx.goals.caffeineGoal > 0 ? ctx.goals.caffeineGoal : 300;
  // Known caffeine is a lower bound, so an overage on known data is genuine.
  const over = logged.filter(d => (d.totals.caffeine || 0) > goal).length;
  if (over < 3) return null;
  return {
    id: 'caffeine-over',
    domain: 'food',
    severity: Math.min(0.8, 0.3 + (over / logged.length) * 0.45),
    tone: 'warn',
    eyebrow: `OPPORTUNITY \u00B7 LAST ${ctx.windowDays} DAYS`,
    headline: `Caffeine went over ${goal} mg on ${over} of ${logged.length} days`,
    sub: 'Swapping the last cup of the day for decaf or half-caf is usually the smallest change.',
    series: seriesFrom(ctx.days, d => d.totals.caffeine, d => d.hasFood && (d.totals.caffeine || 0) > goal, 'mg'),
  };
}

function detectNursingPositive(ctx) {
  const logged = ctx.days.filter(d => d.hasFood);
  const floor = ctx.goals.calories || 0;
  const hits = logged.filter(d => floor && d.totals.calories >= floor * FLOOR_SHORT).length;
  if (hits >= 5) {
    return {
      id: 'good-floor', domain: 'food', severity: 0.1, tone: 'good',
      eyebrow: `NICE WORK \u00B7 LAST ${ctx.windowDays} DAYS`,
      headline: `Ate enough ${hits} of ${logged.length} days`,
      sub: 'A steady week of meeting your floor.',
      series: seriesFrom(ctx.days, d => d.totals.calories, d => d.hasFood && d.totals.calories >= floor * FLOOR_SHORT, 'cal'),
    };
  }
  return {
    id: 'keep-going', domain: 'food', severity: 0.05, tone: 'neutral',
    eyebrow: `THIS WEEK \u00B7 LAST ${ctx.windowDays} DAYS`,
    headline: 'Keep logging to unlock insights',
    sub: 'A few more logged days sharpens your weekly opportunity.',
    series: null,
  };
}

// No calories-over and no weight-loss framing in nursing mode.
const NURSING_DETECTORS = [
  detectUnderFloor,
  detectProteinShort,
  detectLowWaterWeek,
  detectCaffeineOver,
  detectLowFiberWeek,
  detectHighSodiumWeek,
];

// GDM: report the pattern, never name a food. The other modes' tips suggest baked
// potato, beans, lentils and oats, which can use up a whole meal's carbs.
const GDM_SUBS = {
  'sodium-protein-cross': 'Worth raising with your care team, who can fit both into your plan.',
  'protein-short': 'Your care team can help you fit more protein into your plan.',
  'sodium-high-week': 'Sauces, cured meats, and packaged snacks are the usual sources.',
  'fiber-low-week': 'Your care team can help you add fiber within your carb plan.',
};

// No calories-over or weight-loss framing during pregnancy either.
const GDM_DETECTORS = [
  detectSodiumProteinCross,
  detectProteinShort,
  detectHighSodiumWeek,
  detectLowFiberWeek,
];

const DETECTORS = [
  detectSodiumProteinCross,
  detectCaloriesOver,
  detectProteinShort,
  detectHighSodiumWeek,
  detectLowFiberWeek,
];

// Domain preference for tie-breaking (cross-signal is the most compelling).
const DOMAIN_RANK = { cross: 2, food: 1 };

// Pure ranking: returns all firing insights (highest severity first) plus a
// guaranteed positive fallback at the tail.
export function rankOpportunities(ctx) {
  const nursing = !!(ctx.goals && ctx.goals.nursing);
  const gdm = !nursing && !!(ctx.goals && ctx.goals.gdm);
  const fired = (nursing ? NURSING_DETECTORS : gdm ? GDM_DETECTORS : DETECTORS).map(fn => {
    try {
      const o = fn(ctx);
      return o && gdm ? { ...o, sub: GDM_SUBS[o.id] || '' } : o;
    } catch { return null; }
  }).filter(Boolean);

  fired.sort((a, b) => {
    if (Math.abs(b.severity - a.severity) > 0.08) return b.severity - a.severity;
    return (DOMAIN_RANK[b.domain] || 0) - (DOMAIN_RANK[a.domain] || 0);
  });

  return [...fired, nursing ? detectNursingPositive(ctx) : detectPositive(ctx)];
}

// Convenience: the single top opportunity for a window ending today.
export function getOpportunity(today, windowDays = 7) {
  const ctx = buildContext(today, windowDays);
  return rankOpportunities(ctx)[0];
}
