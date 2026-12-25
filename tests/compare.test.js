// tests/compare.test.js — "Today so far / Last 7 days" card maths (js/compare.js)
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetStorage } from './setup.js';
import * as store from '../js/store.js';
import { shiftDate } from '../js/ui.js';
import { buildCompareContext, compareToday, compareWeeks, getComparison, sayChange, targetState } from '../js/compare.js';

const TODAY = '2026-12-24';
const ago = (n) => shiftDate(TODAY, -n);
const GOALS = { ...store.DEFAULT_GOALS };

// Names no common food shares, so nothing is filled in behind the test's back.
const food = (over = {}) => ({ id: Math.random().toString(36), name: 'zz test food', servings: 1, calories: 500, protein: 30, carbs: 40, fat: 10, fiber: 6, sodium: 500, ...over });
const log = (date, meals, water) => store.saveDay(date, {
  meals: { breakfast: [], lunch: [], dinner: [], snacks: [], ...meals }, ...(water ? { water } : {}),
});
const fullDay = (over) => ({ breakfast: [food(over)], lunch: [food(over)], dinner: [food(over)] });
const fill = (from, to, make = () => fullDay()) => { for (let n = from; n <= to; n++) { const m = make(n); if (m) log(ago(n), m); } };
const row = (part, key) => part.rows.find(r => r.key === key);
const ctx = (goals = GOALS) => { store.saveGoals(goals); return buildCompareContext(TODAY); };

beforeEach(() => resetStorage());

describe('today is compared with the same meals', () => {
  test('a half-logged day is not read as under your average', () => {
    fill(1, 7);
    log(TODAY, { breakfast: [food()], lunch: [food()] });
    const t = compareToday(ctx());
    assert.equal(t.meals, 'Breakfast and lunch');
    assert.equal(row(t, 'calories').value, 1000);
    assert.equal(row(t, 'calories').usual, 1000); // not 1500
    assert.equal(row(t, 'calories').say, 'Similar');
  });

  test('works on old foods with no eatenAt, and ignores it when present', () => {
    fill(1, 7);
    log(TODAY, { breakfast: [food({ eatenAt: Date.now() })] });
    assert.equal(row(compareToday(ctx()), 'protein').usual, 30);
  });

  test('once dinner is in, whole days are compared', () => {
    fill(1, 7, () => ({ ...fullDay(), snacks: [food()] }));
    log(TODAY, fullDay());
    const t = compareToday(ctx());
    assert.equal(t.meals, 'Whole day');
    assert.equal(row(t, 'calories').usual, 2000);
    assert.equal(row(t, 'calories').say, '500 less');
  });

  test('a past day without that meal is left out, not a zero', () => {
    fill(1, 7, n => (n <= 3 ? { lunch: [food()], dinner: [food()] } : fullDay()));
    log(TODAY, { breakfast: [food()] });
    assert.equal(row(compareToday(ctx()), 'calories').usual, 500);
  });

  test('a snack counts at once; past days need no snack', () => {
    fill(1, 7, n => ({ ...fullDay(), snacks: n <= 2 ? [food({ calories: 350 })] : [] }));
    log(TODAY, { breakfast: [food()], snacks: [food({ calories: 100 })] });
    const t = compareToday(ctx());
    assert.equal(t.meals, 'Breakfast and snacks');
    assert.equal(row(t, 'calories').value, 600); // same total as Daily shows
    assert.equal(row(t, 'calories').usual, 600); // 500 + (350 × 2) / 7
  });

  test('fewer than 3 matching days: targets still show, no claim', () => {
    fill(1, 7, n => (n <= 2 ? fullDay() : { lunch: [food()], dinner: [food()] }));
    log(TODAY, { breakfast: [food()] });
    const t = compareToday(ctx());
    assert.equal(t.hasUsual, false);
    assert.equal(row(t, 'protein').say, '');
    assert.equal(row(t, 'protein').target, 150);
    assert.match(t.note, /Too few past days/);
  });

  test('nothing logged today: no today half', () => {
    fill(1, 7);
    assert.equal(compareToday(ctx()), null);
  });
});

describe('unknown values', () => {
  test('incomplete sodium today shows what is known and makes no claim', () => {
    fill(1, 7);
    log(TODAY, { breakfast: [food({ sodium: 400 }), food({ sodium: null })] });
    const r = row(compareToday(ctx()), 'sodium');
    assert.equal(r.approx, true);
    assert.equal(r.value, 400);
    assert.equal(r.say, 'Incomplete');
  });

  test('past days with unknown sodium are left out of "usual"', () => {
    fill(1, 7, n => fullDay(n <= 4 ? {} : { sodium: undefined }));
    log(TODAY, { breakfast: [food()] });
    assert.equal(row(compareToday(ctx()), 'sodium').usual, 500);
    fill(1, 7, n => fullDay(n <= 2 ? {} : { sodium: null }));
    const t = compareToday(ctx());
    assert.equal(row(t, 'sodium').usual, null);
    assert.equal(row(t, 'sodium').say, '');
    assert.match(t.note, /No usual for sodium yet/);
  });

  test('a week with too few complete days has no sodium average', () => {
    fill(1, 28, n => fullDay(n <= 4 ? { sodium: null } : {}));
    const w = compareWeeks(ctx());
    const r = row(w, 'sodium');
    assert.equal(r.value, null);
    assert.equal(r.say, 'Incomplete');
    assert.equal(r.state, '');
    assert.match(w.note, /Sodium needs 4 days where every food has a value/);
    assert.equal(row(w, 'protein').value, 90);
  });

  test('says how many days sodium uses when some are left out', () => {
    fill(1, 28, n => fullDay(n <= 2 ? { sodium: null } : {}));
    assert.match(compareWeeks(ctx()).note, /Sodium uses the 5 days/);
  });
});

describe('last 7 days', () => {
  test('ends yesterday: today never moves the average', () => {
    fill(1, 28);
    const before = row(compareWeeks(ctx()), 'calories').value;
    log(TODAY, { breakfast: [food({ calories: 5000 })], lunch: [food()] });
    assert.equal(row(compareWeeks(ctx()), 'calories').value, before);
  });

  test('week boundaries: day 7 is this week, day 8 the week before, day 29 is out', () => {
    fill(1, 29, n => fullDay({ protein: n <= 7 ? 40 : n <= 14 ? 30 : n <= 21 ? 20 : n <= 28 ? 10 : 9999 }));
    assert.deepEqual(row(compareWeeks(ctx()), 'protein').weeks, [30, 60, 90, 120]);
  });

  test('crosses a month, a year and a clock change without losing a day', () => {
    store.saveGoals(GOALS);
    for (const day of ['2027-01-03', '2026-03-10', '2026-11-03']) {
      const dates = buildCompareContext(day).weeks.flat().map(d => d.date);
      assert.equal(new Set(dates).size, 28);
      assert.equal(dates[27], shiftDate(day, -1));
      assert.equal(dates[0], shiftDate(day, -28));
    }
  });

  test('unlogged and one-meal days are left out, never zero', () => {
    fill(1, 28, n => (n === 2 ? null : n === 3 ? { breakfast: [food()] } : fullDay()));
    const w = compareWeeks(ctx());
    assert.equal(row(w, 'calories').value, 1500);
    assert.match(w.note, /^5 of 7 days logged\. 1 more had only one meal, so it is left out\./);
  });

  test('a thin earlier week is a gap, not a low bar', () => {
    fill(1, 28, n => (n >= 15 && n <= 21 && n > 17 ? null : fullDay()));
    const w = compareWeeks(ctx());
    assert.equal(row(w, 'calories').weeks[1], null);
    assert.equal(row(w, 'calories').say, 'Similar');
    assert.equal(w.versus, 'vs earlier weeks');
    assert.match(w.note, /flat bar/);
  });

  test('no earlier weeks: averages and targets, no comparison', () => {
    fill(1, 7);
    const w = compareWeeks(ctx());
    assert.equal(w.versus, '');
    assert.equal(row(w, 'protein').say, '');
    assert.equal(row(w, 'protein').value, 90);
  });

  test('under 4 counted days: no averages', () => {
    fill(1, 3);
    const w = compareWeeks(ctx());
    assert.equal(w.rows.length, 0);
    assert.match(w.note, /3 of 7 days/);
  });
});

describe('new users', () => {
  test('no data at all: one quiet line', () => {
    const c = getComparison(ctx());
    assert.equal(c.today, null);
    assert.equal(c.week, null);
    assert.match(c.starter, /So far: 0\./);
  });
  test('first day logged: still the quiet line', () => {
    log(TODAY, fullDay());
    assert.ok(getComparison(ctx()).starter);
  });
  test('breakfast-only logger still gets today compared', () => {
    fill(1, 7, () => ({ breakfast: [food()] }));
    log(TODAY, { breakfast: [food()] });
    const c = getComparison(ctx());
    assert.equal(c.starter, null);
    assert.equal(row(c.today, 'calories').say, 'Similar');
    assert.equal(c.week.rows.length, 0);
  });
});

describe('wording and target colour', () => {
  test('sayChange', () => {
    assert.equal(sayChange(68, 54), '14 more');
    assert.equal(sayChange(840, 910, 10), 'Similar');
    assert.equal(sayChange(1240, 890, 10), '350 more');
    assert.equal(sayChange(3000, 1000, 10), '2,000 more');
    assert.equal(sayChange(1.2, 1), 'Similar'); // rounds to nothing
    assert.equal(sayChange(0, 0), 'Similar');
    assert.equal(sayChange(5, 0), '5 more');
  });

  test('build-toward and keep-under point opposite ways', () => {
    const done = { finished: true }, open = { finished: false };
    const build = { kind: 'build', target: 150 }, under = { kind: 'under', target: 2300 }, near = { kind: 'near', target: 2000 };
    assert.equal(targetState(150, build, open), 'met');
    assert.equal(targetState(400, build, done), 'met'); // more is never flagged
    assert.equal(targetState(149, build, done), '');    // short is grey, not amber
    assert.equal(targetState(2300, under, done), 'met');
    assert.equal(targetState(2301, under, done), 'over');
    assert.equal(targetState(900, under, open), '');    // unfinished: no verdict
    assert.equal(targetState(2400, under, open), 'over');
    assert.equal(targetState(2010, near, done), 'met');
    assert.equal(targetState(2010, near, open), '');
    assert.equal(targetState(2200, near, done), 'over');
    assert.equal(targetState(1500, near, done), '');    // a deficit is not praised
    assert.equal(targetState(null, under, done), '');
  });
});

describe('modes', () => {
  const nursing = { ...GOALS, nursing: true, calories: 1400, protein: 90 };
  const gdm = { ...GOALS, gdm: true };

  test('nursing: calories are a floor, water by week only, no sodium', () => {
    fill(1, 28);
    log(TODAY, fullDay({ calories: 1000 }));
    const c = ctx(nursing);
    assert.deepEqual(compareToday(c).rows.map(r => r.key), ['calories', 'protein']);
    assert.equal(row(compareToday(c), 'calories').state, 'met'); // 3000 vs 1400 floor
    assert.equal(row(compareWeeks(c), 'calories').state, 'met');
    assert.equal(row(compareWeeks(c), 'water'), undefined);      // never tracked
  });

  test('nursing: a day with no water is untracked, not zero', () => {
    for (let n = 1; n <= 7; n++) log(ago(n), fullDay(), n <= 5 ? 10 : 0);
    assert.equal(row(compareWeeks(ctx(nursing)), 'water').value, 10);
  });

  test('gdm: no calories row, carbs carry no target or colour', () => {
    fill(1, 28, () => fullDay({ carbs: 200 }));
    log(TODAY, { breakfast: [food({ carbs: 200 })] });
    const c = ctx(gdm);
    for (const part of [compareToday(c), compareWeeks(c)]) {
      assert.equal(row(part, 'calories'), undefined);
      assert.equal(row(part, 'carbs').target, null);
      assert.equal(row(part, 'carbs').state, '');
    }
  });

  test('gdm: a low reading is not in range; under 10 readings makes no claim', () => {
    fill(1, 28);
    const at = (n, h) => new Date(`${ago(n)}T${String(h).padStart(2, '0')}:00:00`).getTime();
    for (let n = 1; n <= 5; n++) {
      store.addGlucoseReading({ value: 120, type: 'lunch', ts: at(n, 13) });
      store.addGlucoseReading({ value: n === 1 ? 60 : 90, type: 'fasting', ts: at(n, 7) });
    }
    for (let n = 8; n <= 16; n++) store.addGlucoseReading({ value: 180, type: 'lunch', ts: at(n, 13) });
    const r = row(compareWeeks(ctx(gdm)), 'inRange');
    assert.equal(r.value, 90);
    assert.deepEqual(r.weeks.slice(0, 3), [null, null, null]);
    assert.equal(r.say, '');
    assert.equal(r.state, '');
    assert.equal(r.target, null);
  });

  test('gdm: readings away from the test time are not counted', () => {
    const at = (n, h) => new Date(`${ago(n)}T${String(h).padStart(2, '0')}:00:00`).getTime();
    for (let n = 1; n <= 7; n++) {
      log(ago(n), { lunch: [food({ eatenAt: at(n, 12) })], dinner: [food()] });
      store.addGlucoseReading({ value: 90, type: 'fasting', ts: at(n, 7) });
      store.addGlucoseReading({ value: 150, type: 'lunch', ts: at(n, 13) });
      store.addGlucoseReading({ value: 100, type: 'lunch', ts: at(n, 15) }); // 3 hours later
    }
    assert.equal(row(compareWeeks(ctx(gdm)), 'inRange').value, 50);
  });

  test('gdm: readings show even when food was barely logged', () => {
    for (let n = 1; n <= 7; n++) for (const h of [7, 13]) {
      store.addGlucoseReading({ value: 90, type: 'fasting', ts: new Date(`${ago(n)}T${String(h).padStart(2, '0')}:00:00`).getTime() });
    }
    const c = getComparison(ctx(gdm));
    assert.deepEqual(c.week.rows.map(r => r.key), ['inRange']);
  });

  test('readings never appear outside gdm mode', () => {
    fill(1, 28);
    assert.equal(row(compareWeeks(ctx()), 'inRange'), undefined);
  });
});

test('getDayTotals can total just some meals', () => {
  log(TODAY, fullDay());
  assert.equal(store.getDayTotals(TODAY, ['breakfast']).calories, 500);
  assert.equal(store.getDayTotals(TODAY).calories, 1500);
});
