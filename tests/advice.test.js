// tests/advice.test.js — the foods and numbers the app puts in front of people.
// Written after the high-sodium card recommended cottage cheese (700-900 mg a cup).
import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import './setup.js';
import { COMMON_FOODS } from '../js/common-foods.js';
import { findLowerSodiumSwap, LOW_SODIUM_MG } from '../js/api.js';
import { rankOpportunities, LOW_SODIUM_PROTEINS, POTASSIUM_RICH } from '../js/opportunity.js';
import { getMacroFooterStatus, getMacroFooterText } from '../js/ui.js';
import * as glu from '../js/glucose.js';
import * as store from '../js/store.js';

// A week that is short on protein and fiber and over on sodium every day.
const week = (goals = {}) => ({
  today: '2026-12-07', windowDays: 7, prior: [],
  goals: { ...store.DEFAULT_GOALS, ...goals },
  days: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-12-0${i + 1}`, hasFood: true, water: 0,
    totals: { calories: 1900, protein: 40, carbs: 180, fat: 60, sodium: 3500, fiber: 8 },
  })),
});
const card = (id, goals) => rankOpportunities(week(goals)).find(o => o.id === id);

describe('foods named on a high-sodium card are low in sodium', () => {
  test('every food in the two lists is at or under the low-sodium line', () => {
    for (const f of [...LOW_SODIUM_PROTEINS, ...POTASSIUM_RICH]) {
      assert.ok(f.sodium >= 0 && f.sodium <= LOW_SODIUM_MG, `${f.text}: ${f.sodium} mg`);
    }
  });
  test('the cards name exactly those lists', () => {
    const cross = card('sodium-protein-cross').sub;
    for (const f of LOW_SODIUM_PROTEINS) assert.ok(cross.includes(f.text), f.text);
    const high = card('sodium-high-week').sub;
    for (const f of POTASSIUM_RICH) assert.ok(high.includes(f.text), f.text);
  });
  test('neither card names a salty food from the app\'s own list', () => {
    const text = `${card('sodium-protein-cross').sub} ${card('sodium-high-week').sub}`.toLowerCase().replaceAll('without salt', '');
    for (const f of COMMON_FOODS.filter(x => x.sodium >= 460)) {
      const name = f.name.toLowerCase().replace(/\s*\(.*$/, '');
      assert.ok(!new RegExp(`\\b${name.replace(/[^a-z0-9 ]/g, '.')}\\b`).test(text), f.name);
    }
  });
});

describe('lower-sodium swaps', () => {
  const swap = (name, sodium = 700, protein = 8) => findLowerSodiumSwap({ name, sodium, protein })?.name ?? null;
  test('every swap for a built-in food is low in sodium and at most half as salty', () => {
    let n = 0;
    for (const f of COMMON_FOODS) {
      const s = findLowerSodiumSwap(f);
      if (!s) continue;
      n++;
      assert.ok(s.sodium <= LOW_SODIUM_MG && s.sodium <= f.sodium * 0.5, `${f.name} -> ${s.name}`);
      assert.notEqual(s.name, f.name);
    }
    assert.ok(n >= 10, `only ${n} swaps: is a swap name missing from COMMON_FOODS?`);
  });
  test('same kind of food', () => {
    assert.equal(swap('Cottage Cheese (low fat)', 760, 25), 'Greek Yogurt (plain, nonfat)');
    assert.equal(swap('Rotisserie Chicken'), 'Chicken Breast (grilled)');
    assert.equal(swap('Honey Smoked Turkey Breast'), 'Turkey Breast (roasted)');
    assert.equal(swap('Ham (deli sliced)'), 'Pork Tenderloin (roasted)');
  });
  test('no suggestion for condiments, mixed dishes, or when it would ignore how someone eats', () => {
    for (const n of ['Soy Sauce', 'Salt (table, ¼ tsp)', 'Reuben Sandwich', 'Ham & Swiss', 'Chicken Fried Rice',
      'Chicken fried steak', 'Vegan chicken nuggets', 'Turkey ham', 'Tomato Soup', 'Lasagna (meat)']) assert.equal(swap(n), null, n);
  });
});

describe('GDM mode reports patterns and names no foods', () => {
  test('no opportunity card names a food or makes a blood sugar claim', () => {
    const cards = rankOpportunities(week({ gdm: true }));
    assert.ok(cards.length >= 4);
    for (const o of cards) {
      assert.ok(o.sub, o.id);
      assert.doesNotMatch(o.sub, /potato|bean|lentil|oat|berr|banana|avocado|yogurt|cheese|edamame|chicken|steadies|losing/i, o.id);
    }
  });
  test('the day\'s carbs are never flagged as too many, or called in range', () => {
    const goals = { ...store.DEFAULT_GOALS, gdm: true };
    const totals = { carbs: 260, fat: 40, saturatedFat: 5 };
    assert.equal(getMacroFooterStatus(totals, goals).carbsHigh, false);
    assert.equal(getMacroFooterStatus(totals, { ...goals, gdm: false }).carbsHigh, true);
    assert.doesNotMatch(getMacroFooterText({ ...totals, carbs: 60 }, goals), /in range/);
  });
  test('the weight-loss protein default is replaced, a chosen one is kept, and leaving restores it', () => {
    const on = store.goalsForMode({ ...store.DEFAULT_GOALS }, 'gdm', null);
    assert.equal(on.protein, store.GDM_DEFAULT_PROTEIN);
    assert.equal(store.goalsForMode(on, 'standard', null).protein, store.DEFAULT_GOALS.protein);
    assert.equal(store.goalsForMode({ ...store.DEFAULT_GOALS, protein: 110 }, 'gdm', null).protein, 110);
  });
});

describe('only a reading at the test time teaches about a food', () => {
  const T1 = { fasting: 95, postMeal: 140, window: 1 };
  const T2 = { fasting: 95, postMeal: 120, window: 2 };
  const base = new Date(2026, 11, 1, 18, 0).getTime();
  const DAY = 864e5;
  const run = (minutes, value, targets, { timed = true } = {}) => {
    const eaten = [0, 1, 2, 3].map(i => base + i * DAY);
    const getDay = (d) => ({ meals: { dinner: eaten.filter(t => glu.dateKeyForTs(t) === d)
      .map(t => ({ name: 'Rice', carbs: 45, servings: 1, ...(timed ? { eatenAt: t } : {}) })) } });
    const readings = eaten.flatMap((t, i) => [].concat(minutes).map((m, j) => ({ id: `${i}-${j}`, type: 'dinner', value: [].concat(value)[j], ts: t + m * 60000 })));
    return glu.learnFoods(glu.pairAll(readings, getDay, targets)).rice;
  };
  test('late readings never make a food look in range', () => {
    assert.equal(run(60, 120, T1).verdict, 'good');
    assert.equal(run(120, 130, T1), undefined);
    assert.equal(run(210, 100, T1), undefined);
    assert.equal(run(60, 118, T2), undefined);
    assert.equal(run(120, 110, T2).verdict, 'good');
  });
  test('a meal with no time is not counted', () => {
    assert.equal(run(60, 120, T1, { timed: false }), undefined);
  });
  test('the on-time reading is kept over an earlier one', () => {
    const rec = run([25, 60], [110, 160], T1);
    assert.equal(rec.verdict, 'high');
    assert.equal(rec.avg, 160);
  });
});

describe('GDM carb budgets are never invented', () => {
  const MEALS = ['breakfast', 'lunch', 'dinner', 'snacks'];
  const budgets = (goals) => { store.saveGoals({ ...store.DEFAULT_GOALS, gdm: true, ...goals }); return MEALS.map(store.getMealCarbTarget); };
  const OLD = { carbsBreakfast: 30, carbsLunch: 30, carbsDinner: 30, carbsSnack: 15 };
  test('nothing is set until she enters it', () => {
    assert.deepEqual(budgets({}), [null, null, null, null]);
    assert.equal(store.hasCarbBudgets(), false);
  });
  test('the old built-in 30/30/30/15 is treated as not set, unless she typed it', () => {
    assert.deepEqual(budgets(OLD), [null, null, null, null]);
    assert.deepEqual(budgets({ ...OLD, carbsEntered: true }), [30, 30, 30, 15]);
  });
  test('numbers someone already changed are kept, and one number is enough', () => {
    assert.deepEqual(budgets({ ...OLD, carbsLunch: 45 }), [30, 45, 30, 15]);
    assert.deepEqual(budgets({ carbsBreakfast: 30, carbsEntered: true }), [30, null, null, null]);
    assert.equal(store.hasCarbBudgets(), true);
  });
});
