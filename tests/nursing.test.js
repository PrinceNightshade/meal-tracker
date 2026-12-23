// tests/nursing.test.js — nursing mode: calorie floor, caffeine totals, footer, week bars, insights
import { test, describe, beforeEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { resetStorage } from './setup.js';
import * as store from '../js/store.js';
import { getRingColorClass, getFloorNote, getMacroFooterStatus, getMacroFooterText, getWeekBars } from '../js/ui.js';
import { rankOpportunities } from '../js/opportunity.js';

beforeEach(() => resetStorage());

const DATE = '2026-11-10';
const food = (name, extra = {}) => ({ name, calories: 100, protein: 5, carbs: 10, fat: 2, servings: 1, ...extra });

describe('calorie ring as a floor', () => {
  test('normal mode: over goal is red', () => {
    assert.equal(getRingColorClass(2300, 2000), 'ring-fill--over');
  });
  test('floor mode: over goal stays green', () => {
    assert.equal(getRingColorClass(2900, 2400, { floor: true }), 'ring-fill--good');
  });
  test('floor mode: well under is still flagged', () => {
    assert.equal(getRingColorClass(1000, 2400, { floor: true }), 'ring-fill--over');
    assert.equal(getRingColorClass(1500, 2400, { floor: true }), 'ring-fill--warn');
    assert.equal(getRingColorClass(2100, 2400, { floor: true }), 'ring-fill--good');
  });
});

describe('getFloorNote', () => {
  const goals = { nursing: true, calories: 2400, protein: 90 };
  test('silent outside nursing mode', () => {
    assert.equal(getFloorNote({ calories: 500 }, { calories: 2400 }, { isToday: true, hour: 20, logged: true }), null);
  });
  test('silent during the day, speaks up in the evening', () => {
    const totals = { calories: 1640, protein: 80 };
    assert.equal(getFloorNote(totals, goals, { isToday: true, hour: 11, logged: true }), null);
    const note = getFloorNote(totals, goals, { isToday: true, hour: 18, logged: true });
    assert.equal(note.headline, '760 to go before your floor');
  });
  test('silent when close to the floor or nothing is logged', () => {
    assert.equal(getFloorNote({ calories: 2000 }, goals, { isToday: true, hour: 20, logged: true }), null);
    assert.equal(getFloorNote({ calories: 0 }, goals, { isToday: true, hour: 20, logged: false }), null);
  });
  test('past day that ended short', () => {
    assert.equal(getFloorNote({ calories: 1700 }, goals, { isToday: false, logged: true }).headline, 'Ended 700 under your floor');
    assert.equal(getFloorNote({ calories: 2200 }, goals, { isToday: false, logged: true }), null);
  });
});

describe('caffeine totals', () => {
  test('sums known caffeine across servings', () => {
    store.addFoodToMeal(DATE, 'breakfast', food('Zzz Brew', { caffeine: 95, servings: 2 }));
    store.addFoodToMeal(DATE, 'lunch', food('Plain rice bowl'));
    const t = store.getDayTotals(DATE);
    assert.equal(t.caffeine, 190);
    assert.equal(t.caffeineIncomplete, false);
  });
  test('common-food caffeine fills in for foods logged before the field existed', () => {
    store.addFoodToMeal(DATE, 'breakfast', food('Black Coffee'));
    assert.equal(store.getDayTotals(DATE).caffeine, 95);
  });
  test('a caffeinated-sounding food with no value marks the total incomplete, never guesses', () => {
    store.addFoodToMeal(DATE, 'breakfast', food('Corner Cafe Oat Latte'));
    const t = store.getDayTotals(DATE);
    assert.equal(t.caffeine, 0);
    assert.equal(t.caffeineIncomplete, true);
  });
  test('decaf and herbal are not flagged', () => {
    assert.equal(store.likelyHasCaffeine('Decaf Coffee'), false);
    assert.equal(store.likelyHasCaffeine('Herbal Tea'), false);
    assert.equal(store.likelyHasCaffeine('Steak'), false);
    assert.equal(store.likelyHasCaffeine('Iced Tea'), true);
  });
});

describe('suggested goals in nursing mode', () => {
  beforeEach(() => {
    store.saveProfile({ sex: 'female', birthYear: 1990, heightFt: 5, heightIn: 6, activityLevel: 'light' });
    store.saveWeight(DATE, 150);
  });
  test('adds the nursing allowance to maintenance and ignores a weight-loss goal', () => {
    store.saveGoals({ ...store.DEFAULT_GOALS, nursing: true, protein: 90, weightGoal: 130 });
    const s = store.getSuggestedGoals();
    assert.equal(s.calories, s.tdee + store.NURSING_EXTRA_KCAL);
    assert.equal(s.protein, 90);
    assert.match(s.description, /nursing/);
  });
  test('non-nursing behaviour is unchanged (deficit toward a lower weight goal)', () => {
    store.saveGoals({ ...store.DEFAULT_GOALS, weightGoal: 130 });
    const s = store.getSuggestedGoals();
    assert.ok(s.calories < s.tdee);
  });
});

describe('no calorie deficit in GDM mode', () => {
  beforeEach(() => {
    store.saveProfile({ sex: 'female', birthYear: 1990, heightFt: 5, heightIn: 6, activityLevel: 'light' });
    store.saveWeight(DATE, 180);
  });
  test('suggested goals ignore a stored weight-loss goal', () => {
    store.saveGoals({ ...store.DEFAULT_GOALS, gdm: true, weightGoal: 130 });
    const s = store.getSuggestedGoals();
    assert.equal(s.calories, s.tdee);
    assert.equal(s.description, 'maintenance');
  });
  test('switching to GDM lifts a leftover deficit and leaving puts it back', () => {
    const est = store.estimateTDEE();
    const before = { ...store.DEFAULT_GOALS, calories: est.tdee - 500, weightGoal: 130 };
    const gdm = store.goalsForMode(before, 'gdm', est);
    assert.equal(gdm.gdm, true);
    assert.equal(gdm.calories, est.tdee);
    const back = store.goalsForMode(gdm, 'standard', est);
    assert.equal(back.gdm, false);
    assert.equal(back.calories, before.calories);
    assert.equal('preGdm' in back, false);
  });
  test('a higher calorie goal is left alone', () => {
    const est = store.estimateTDEE();
    const gdm = store.goalsForMode({ ...store.DEFAULT_GOALS, calories: est.tdee + 300 }, 'gdm', est);
    assert.equal(gdm.calories, est.tdee + 300);
  });
  test('GDM → nursing → standard restores the original goals', () => {
    const est = store.estimateTDEE();
    const before = { ...store.DEFAULT_GOALS, calories: est.tdee - 500 };
    const nursing = store.goalsForMode(store.goalsForMode(before, 'gdm', est), 'nursing', est);
    assert.equal(nursing.gdm, false);
    assert.equal(nursing.calories, est.tdee + store.NURSING_EXTRA_KCAL);
    const back = store.goalsForMode(nursing, 'standard', est);
    assert.equal(back.calories, before.calories);
    assert.equal(back.protein, before.protein);
  });
});

describe('footer in nursing mode', () => {
  const goals = { nursing: true, carbs: 200, fat: 65, satFatGoal: 20, addedSugars: 25, sodiumGoal: 2300 };
  test('calm line carries sugar and sodium', () => {
    const text = getMacroFooterText({ carbs: 180, fat: 58, saturatedFat: 10, addedSugars: 14, sodium: 1420 }, goals);
    assert.equal(text, 'Carbs 180g · Fat 58g · Sugar 14g · Sodium 1420mg');
  });
  test('sodium over 110% escalates', () => {
    const totals = { carbs: 180, fat: 58, saturatedFat: 10, addedSugars: 14, sodium: 2600 };
    assert.equal(getMacroFooterStatus(totals, goals).sodiumHigh, true);
    assert.match(getMacroFooterText(totals, goals), /Running high .* sodium 2600mg vs 2300mg/);
  });
  test('sugar and sodium never escalate the footer outside nursing mode', () => {
    const s = getMacroFooterStatus({ carbs: 100, fat: 40, saturatedFat: 5, addedSugars: 90, sodium: 5000 }, { ...goals, nursing: false });
    assert.equal(s.sugarHigh, false);
    assert.equal(s.sodiumHigh, false);
  });
});

describe('week bars in nursing mode', () => {
  test('calories (floor), protein, water', () => {
    const days = [
      { date: '2026-11-08', logged: true, totals: { calories: 2500, protein: 95, water: 12 } },
      { date: '2026-11-09', logged: true, totals: { calories: 1500, protein: 60, water: 5 } },
      { date: '2026-11-10', logged: false, totals: { calories: 0, protein: 0, water: 0 } },
    ];
    const rows = getWeekBars(days, { nursing: true, calories: 2400, protein: 90, waterGoal: 12 });
    assert.deepEqual(rows.map(r => r.key), ['calories', 'protein', 'water']);
    assert.equal(rows[0].summary, 'HIT 1 OF 2');
    assert.equal(rows[0].bars[0].state, 'hit'); // over the floor is a hit, never "over"
    assert.equal(rows[2].bars[2].state, 'empty');
  });
});

describe('nursing insights', () => {
  function ctx(cals, { water = [], caffeine = [], nursing = true } = {}) {
    const days = cals.map((c, i) => ({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      hasFood: c !== null, water: water[i] ?? 0,
      totals: { calories: c ?? 0, protein: 100, carbs: 150, fat: 60, addedSugars: 10, sodium: 1500, fiber: 35, caffeine: caffeine[i] ?? 0 },
    }));
    return {
      today: '2026-11-07', windowDays: 7,
      goals: { nursing, calories: 2400, protein: 90, sodiumGoal: 2300, fiberGoal: 30, waterGoal: 12, caffeineGoal: 300 },
      days, prior: [],
    };
  }
  const ids = (c) => rankOpportunities(c).map(o => o.id);

  test('running under the floor is the top insight', () => {
    const top = rankOpportunities(ctx([1500, 1600, 1700, 2500, 2400, 1500, null]))[0];
    assert.equal(top.id, 'under-floor');
    assert.match(top.headline, /Under your calorie floor 4 of 6 logged days/);
  });
  test('eating over the floor is never flagged in nursing mode', () => {
    const list = ids(ctx([2900, 3000, 2800, 2900, 3100, 2700, 2800]));
    assert.ok(!list.includes('calories-over'));
    assert.equal(list[0], 'good-floor');
  });
  test('the same week outside nursing mode still flags calories over', () => {
    assert.ok(ids(ctx([2900, 3000, 2800, 2900, 3100, 2700, 2800], { nursing: false })).includes('calories-over'));
  });
  test('low water only fires for someone who logs water', () => {
    const cals = [2400, 2400, 2400, 2400, 2400, 2400, 2400];
    assert.ok(!ids(ctx(cals)).includes('water-low-week'));
    assert.ok(ids(ctx(cals, { water: [4, 5, 3, 12, 6, 4, 12] })).includes('water-low-week'));
  });
  test('caffeine over the limit on 3+ days', () => {
    const cals = [2400, 2400, 2400, 2400, 2400, 2400, 2400];
    assert.ok(ids(ctx(cals, { caffeine: [350, 400, 320, 100, 100, 100, 100] })).includes('caffeine-over'));
    assert.ok(!ids(ctx(cals, { caffeine: [350, 400, 100, 100, 100, 100, 100] })).includes('caffeine-over'));
  });
});
