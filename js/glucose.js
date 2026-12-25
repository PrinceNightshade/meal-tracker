// glucose.js — GDM mode: blood sugar readings ↔ the foods eaten before them.
//
// Pure logic, no storage and no DOM: callers pass readings, a getDay(date)
// lookup and the targets, so every rule here is unit-tested
// (tests/glucose.test.js).
//
// How the learning works:
//   1. PAIR: each after-meal reading is matched to that day's meal of the same
//      type. When the meal's foods carry an `eatenAt` time (stamped at log, or
//      taken from a meal photo), the reading must fall 20 min – 4 h after it;
//      older foods without a time fall back to "same day, same meal". Only a
//      reading taken AT HER TEST TIME (ON_TIME) teaches anything about a food: blood
//      sugar falls on its own, so 130 three hours later says nothing about the
//      1-hour target, and counting it would make a food look safer than it is.
//   2. CREDIT: the reading is credited to the meal's main carb source, plus any
//      food carrying at least half as many carbs as it (a co-lead, e.g. rice +
//      naan). Rice + tikka masala (45 g vs 18 g) credits only the rice — so a
//      side never borrows the verdict of whatever it was eaten with.
//   3. VERDICT: per food, across all history. Below MIN_PAIRS credited meals the
//      food is "learning" and the app stays quiet. At MIN_PAIRS or more, a food
//      over target in ≥ 75% of them "runs high"; in range in ≥ 75% "keeps you in
//      range"; anything else is "mixed" (no claim either way). A food followed by
//      even one LOW reading is never called in-range.
//
// SAFETY: "in range" means between LOW and the target. A low reading is never
// shown as good, and lows / very high readings carry a "contact your care team"
// message (guidanceFor). The app reports patterns; it never tells her what to eat.
//
// Framing guardrail: these are patterns in her own log, never medical advice;
// targets come from her care team (goals.glucoseFasting / glucosePostMeal).

import { textKey } from './text-key.js';

export const GLUCOSE_TYPES = ['fasting', 'breakfast', 'lunch', 'dinner', 'snack'];

const TYPE_LABELS = {
  fasting: 'Fasting',
  breakfast: 'After breakfast',
  lunch: 'After lunch',
  dinner: 'After dinner',
  snack: 'After snack',
};

export const MIN_PAIRS = 4;          // credited meals before a food gets a verdict
export const CO_LEAD = 0.5;          // a food is credited if it has ≥ half the top food's carbs
export const VERDICT_SHARE = 0.75;   // share of its meals that must agree
const PAIR_MIN_MS = 20 * 60 * 1000;
const PAIR_MAX_MS = 4 * 60 * 60 * 1000;

// Minutes after eating that count as "at" the 1- or 2-hour test.
export const ON_TIME = { 1: [45, 90], 2: [105, 150] };

export function isOnTime(minutesAfter, window = 1) {
  const [from, to] = ON_TIME[window === 2 ? 2 : 1];
  return minutesAfter != null && minutesAfter >= from && minutesAfter <= to;
}

export const DEFAULT_TARGETS = { fasting: 95, postMeal: 140, window: 1 };

// Standard hypoglycemia cut-offs (mg/dL): under 70 is low, under 54 is serious.
// VERY_HIGH is a conservative "call today" line, not a diagnosis. All three need
// a GDM dietitian's sign-off before an App Store launch.
export const LOW = 70;
export const VERY_LOW = 54;
export const VERY_HIGH = 200;

export function typeLabel(type) {
  return TYPE_LABELS[type] || type;
}

// Reading type ↔ meal bucket ('snack' ↔ 'snacks'; fasting has no meal).
export function mealTypeForReading(type) {
  if (type === 'fasting' || !GLUCOSE_TYPES.includes(type)) return null;
  return type === 'snack' ? 'snacks' : type;
}

export function readingTypeForMeal(mealType) {
  return mealType === 'snacks' ? 'snack' : mealType;
}

export function targetFor(reading, targets = DEFAULT_TARGETS) {
  return reading.type === 'fasting' ? targets.fasting : targets.postMeal;
}

export function isLow(reading) {
  return reading.value < LOW;
}

// A reading exactly at the limit counts as above — the conservative direction.
// `offTime` comes from timeReading. Off the test time a target can still be beaten
// (late and still over it, or early and already past the 1-hour number), but it can
// never be met: a normal reading three hours later proves nothing.
export function isHigh(reading, targets = DEFAULT_TARGETS) {
  if (isLow(reading)) return false;
  const target = targetFor(reading, targets);
  return reading.value >= (reading.offTime === 'early' ? Math.max(target, DEFAULT_TARGETS.postMeal) : target);
}

// In range = taken at the test time, not low, strictly under the target (the UI prints "< 140").
export function isInRange(reading, targets = DEFAULT_TARGETS) {
  return !reading.offTime && !isLow(reading) && !isHigh(reading, targets);
}

// 'low' | 'high' | 'off' | 'good' — one word every view styles from. 'off' = taken
// away from her test time and neither low nor high, so no verdict.
export function statusOf(reading, targets = DEFAULT_TARGETS) {
  return isLow(reading) ? 'low' : isHigh(reading, targets) ? 'high' : reading.offTime ? 'off' : 'good';
}

// What to say about a reading that needs action, or null. Never names a food or
// a dose: it points her to her own care team's plan.
export function guidanceFor(reading) {
  const v = reading.value;
  if (!(v > 0)) return null;
  if (v < VERY_LOW) {
    return {
      level: 'urgent',
      headline: `${v} is very low.`,
      body: 'Treat it now the way your care team showed you, check again in 15 minutes, and call them. If you feel faint or confused, or can\u2019t keep food down, get emergency help.',
    };
  }
  if (v < LOW) {
    return {
      level: 'low',
      headline: `${v} is low.`,
      body: 'Follow your care team\u2019s plan for low blood sugar and check again in 15 minutes. Tell them about it, especially if it happens more than once.',
    };
  }
  if (v >= VERY_HIGH) {
    return {
      level: 'urgent',
      headline: `${v} is very high.`,
      body: 'Wash your hands and check again. If it\u2019s still this high, call your care team today. If you feel very unwell, get medical help right away.',
    };
  }
  return null;
}

// Local YYYY-MM-DD for a timestamp (matches the app's day keys).
export function dateKeyForTs(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Likely reading type for a time of day, so the common case is one tap.
export function suggestType(ts = Date.now()) {
  const h = new Date(ts).getHours();
  if (h < 9) return 'fasting';
  if (h < 11) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 18) return 'snack';
  if (h < 22) return 'dinner';
  return 'snack';
}

// "White Rice" / "white rice " / "WHiTe-rice" are one food. Names in any alphabet keep
// their letters, so different dishes are never learned as one.
export const foodKey = textKey;

const carbsOf = (food) => Math.max(0, (Number(food.carbs) || 0) * (Number(food.servings) || 1));

// When the meal was eaten: the earliest `eatenAt` among its foods, or null.
export function mealTime(foods) {
  const times = (foods || []).map(f => Number(f.eatenAt)).filter(t => t > 0);
  return times.length ? Math.min(...times) : null;
}

// The meal's foods with their share of its carbs, biggest first.
export function carbShares(foods) {
  const list = (foods || []).filter(f => f && f.name);
  const total = list.reduce((s, f) => s + carbsOf(f), 0);
  return list
    .map(f => ({ food: f, key: foodKey(f.name), name: f.name, carbs: carbsOf(f), share: total > 0 ? carbsOf(f) / total : 0 }))
    .sort((a, b) => b.carbs - a.carbs);
}

// The foods a reading follows and when they were eaten. A meal is eaten once; snacks
// happen all day, so a snack reading follows the latest snack before it (plus
// anything eaten within half an hour of that), not the first one of the day.
const SNACK_GROUP_MS = 30 * 60 * 1000;
function mealBefore(reading, getDay) {
  const mealType = mealTypeForReading(reading.type);
  const day = mealType ? getDay(dateKeyForTs(reading.ts)) : null;
  const foods = (day && day.meals && day.meals[mealType]) || [];
  if (mealType === 'snacks') {
    const times = foods.map(f => Number(f.eatenAt)).filter(t => t > 0 && t <= reading.ts);
    if (times.length) {
      const last = Math.max(...times);
      const group = foods.filter(f => f.eatenAt <= last && f.eatenAt >= last - SNACK_GROUP_MS);
      return { mealType, foods: group, eaten: mealTime(group) };
    }
  }
  return { mealType, foods, eaten: mealTime(foods) };
}

// A copy of the reading with when it was taken: `minutesAfter` eating (null when
// unknown) and `offTime` 'early' | 'late' | null. With no meal time to go by (nothing
// logged, or logged after the test) it is taken at her word as an on-schedule test.
export function timeReading(reading, getDay, targets = DEFAULT_TARGETS) {
  const { eaten } = mealBefore(reading, getDay);
  const delta = eaten ? reading.ts - eaten : null;
  if (delta == null || delta < PAIR_MIN_MS) return { ...reading, minutesAfter: null, offTime: null };
  const minutesAfter = Math.round(delta / 60000);
  const offTime = isOnTime(minutesAfter, targets.window) ? null
    : minutesAfter < ON_TIME[targets.window === 2 ? 2 : 1][0] ? 'early' : 'late';
  return { ...reading, minutesAfter, offTime };
}

// The meal a reading belongs to, or null. Pure: `getDay(date)` returns a day
// ({ meals: { breakfast: [...], ... } }).
export function pairReading(reading, getDay, targets = DEFAULT_TARGETS) {
  const { mealType, foods, eaten } = mealBefore(reading, getDay);
  if (!mealType) return null;
  const shares = carbShares(foods);
  if (!shares.length) return null;
  if (eaten && (reading.ts - eaten < PAIR_MIN_MS || reading.ts - eaten > PAIR_MAX_MS)) return null;
  const timed = timeReading(reading, getDay, targets);
  return {
    reading,
    date: dateKeyForTs(reading.ts),
    mealType,
    eatenAt: eaten,
    minutesAfter: timed.minutesAfter,
    onTime: isOnTime(timed.minutesAfter, targets.window),
    status: statusOf(timed, targets),
    totalCarbs: Math.round(shares.reduce((s, x) => s + x.carbs, 0)),
    foods: shares,
    high: isHigh(timed, targets),
    low: isLow(reading),
  };
}

// Every after-meal reading paired with its meal. One reading per meal: when
// several match the same meal, the first one at her test time wins, else the
// first after eating. `anyLow` remembers a low among the ones not kept.
export function pairAll(readings, getDay, targets = DEFAULT_TARGETS) {
  const sorted = [...(readings || [])].sort((a, b) => a.ts - b.ts);
  const byMeal = new Map();
  for (const r of sorted) {
    const p = pairReading(r, getDay, targets);
    if (!p) continue;
    const k = `${p.date}|${p.mealType}|${p.mealType === 'snacks' ? p.eatenAt : ''}`;
    const kept = byMeal.get(k);
    const anyLow = p.low || !!(kept && kept.anyLow);
    byMeal.set(k, { ...(!kept || (p.onTime && !kept.onTime) ? p : kept), anyLow });
  }
  return [...byMeal.values()];
}

// The foods a paired reading counts toward (see CREDIT above).
export function creditedFoods(pair) {
  const top = pair.foods[0] ? pair.foods[0].carbs : 0;
  if (!(top > 0)) return [];
  return pair.foods.filter(f => f.carbs > 0 && f.carbs >= top * CO_LEAD);
}

// Per-food record from the on-time pairs. Returns { [foodKey]: record }.
export function learnFoods(pairs) {
  const out = {};
  for (const p of (pairs || []).filter(x => x.onTime)) {
    for (const f of creditedFoods(p)) {
      const rec = out[f.key] || (out[f.key] = {
        key: f.key, name: f.name, n: 0, high: 0, low: 0, inRange: 0, sum: 0, byMeal: {}, food: f.food, lastDate: '',
      });
      rec.n++;
      if (p.high) rec.high++; else if (!p.low) rec.inRange++;
      rec.sum += p.reading.value;
      rec.byMeal[p.mealType] = (rec.byMeal[p.mealType] || 0) + 1;
      if (p.date >= rec.lastDate) { rec.lastDate = p.date; rec.food = f.food; rec.name = f.name; }
    }
  }
  // A low at ANY time after a food keeps it from being called in range.
  for (const p of (pairs || []).filter(x => x.low || x.anyLow)) {
    for (const f of creditedFoods(p)) if (out[f.key]) out[f.key].low++;
  }
  for (const rec of Object.values(out)) {
    rec.avg = Math.round(rec.sum / rec.n);
    rec.mainMeal = Object.entries(rec.byMeal).sort((a, b) => b[1] - a[1])[0][0];
    rec.verdict = verdictFor(rec);
  }
  return out;
}

export function verdictFor(rec) {
  if (rec.n < MIN_PAIRS) return 'learning';
  if (rec.high / rec.n >= VERDICT_SHARE) return 'high';
  if (!rec.low && rec.inRange / rec.n >= VERDICT_SHARE) return 'good';
  return 'mixed';
}

// What to say when this food is about to be logged to `mealType`, or null.
// { kind: 'high', rec, compare } | { kind: 'learning', rec } — 'good' and 'mixed'
// stay quiet at log time (nothing to act on).
export function insightFor(name, mealType, learned) {
  const rec = learned[foodKey(name)];
  if (!rec) return null;
  if (rec.verdict === 'high') return { kind: 'high', rec, compare: findComparison(rec, mealType, learned) };
  if (rec.verdict === 'learning') return { kind: 'learning', rec };
  return null;
}

// A food from HER OWN history that stayed in range at the same meal, shown as a
// second pattern beside the high one. It is not a recommendation and has no
// button. Best = most in-range meals, then lowest avg.
export function findComparison(rec, mealType, learned) {
  const candidates = Object.values(learned).filter(r =>
    r.key !== rec.key && r.verdict === 'good' && (r.byMeal[mealType] || 0) > 0);
  candidates.sort((a, b) => (b.inRange - a.inRange) || (a.avg - b.avg));
  return candidates[0] || null;
}

// Foods for the Trends card, each list sorted strongest first.
export function groupLearned(learned) {
  const all = Object.values(learned);
  return {
    high: all.filter(r => r.verdict === 'high').sort((a, b) => (b.high / b.n - a.high / a.n) || (b.avg - a.avg)),
    good: all.filter(r => r.verdict === 'good').sort((a, b) => (b.inRange - a.inRange) || (a.avg - b.avg)),
    learning: all.filter(r => r.verdict === 'learning'),
    mixed: all.filter(r => r.verdict === 'mixed'),
  };
}

// Summary over readings already filtered to a window. Pass them through timeReading
// first. The in-range share is in range out of every reading with a verdict, so a late
// high or low still counts against it; only normal numbers taken away from the test
// time ('off', counted in `offTime`) are left out. The average is on-time tests only.
export function summarize(readings, targets = DEFAULT_TARGETS) {
  const list = readings || [];
  if (!list.length) return null;
  const avg = (xs) => (xs.length ? Math.round(xs.reduce((s, r) => s + r.value, 0) / xs.length) : null);
  const judged = list.filter(r => statusOf(r, targets) !== 'off');
  const inRange = judged.filter(r => isInRange(r, targets)).length;
  return {
    count: list.length,
    inRange,
    inRangePct: judged.length ? Math.round((inRange / judged.length) * 100) : null,
    offTime: list.length - judged.length,
    low: list.filter(r => isLow(r)).length,
    avgFasting: avg(list.filter(r => r.type === 'fasting')),
    avgPostMeal: avg(list.filter(r => r.type !== 'fasting' && !r.offTime)),
  };
}

export function readingsSince(readings, sinceTs) {
  return (readings || []).filter(r => r.ts >= sinceTs);
}

// EXIF DateTimeOriginal from a JPEG's bytes, as a local-time epoch ms, or null.
// Photos picked from the library usually keep it; the meal time then comes
// from when the picture was taken, not when it was logged.
export function exifDateTaken(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off + 4 < v.byteLength) {
      const marker = v.getUint16(off);
      const size = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) return readExifDate(v, off + 10);
      if ((marker & 0xFF00) !== 0xFF00) return null;
      off += 2 + size;
    }
  } catch { /* malformed — no date */ }
  return null;
}

function readExifDate(v, tiff) {
  const little = v.getUint16(tiff) === 0x4949;
  const u16 = (o) => v.getUint16(o, little);
  const u32 = (o) => v.getUint32(o, little);
  const readAscii = (o, n) => { let s = ''; for (let i = 0; i < n; i++) { const c = v.getUint8(o + i); if (!c) break; s += String.fromCharCode(c); } return s; };
  const findTag = (ifd, tag) => {
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === tag) return e;
    }
    return null;
  };
  const ifd0 = tiff + u32(tiff + 4);
  const exifPtr = findTag(ifd0, 0x8769);
  let entry = exifPtr ? findTag(tiff + u32(exifPtr + 8), 0x9003) : null; // DateTimeOriginal
  if (!entry) entry = findTag(ifd0, 0x0132);                              // DateTime
  if (!entry) return null;
  const s = readAscii(tiff + u32(entry + 8), 19); // "YYYY:MM:DD HH:MM:SS"
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  return isFinite(t) ? t : null;
}
