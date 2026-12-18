// Invariants for the curated food library (js/common-foods.js). COMMON_FOODS
// always outranks USDA / Open Food Facts in search, so a bad entry here
// directly misleads logging. These checks guard the shape and the arithmetic,
// not the exact numbers.
import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import { COMMON_FOODS } from '../js/common-foods.js';

const OPTIONAL = ['sodium', 'addedSugars', 'fiber', 'saturatedFat', 'caffeine'];
const words = (s) => new Set(String(s).split(/\s+/));
const isAlcohol = (f) => words(f.tags).has('alcohol');
const key = (name) => name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function failures(check) {
  return COMMON_FOODS.filter((f) => !check(f)).map((f) => f.name);
}

describe('COMMON_FOODS invariants', () => {
  test('every entry has the required shape', () => {
    const bad = failures((f) =>
      typeof f.name === 'string' && f.name.trim() === f.name && f.name.length > 0 &&
      Number(f.servingSize) > 0 && typeof f.servingUnit === 'string' && f.servingUnit.trim() !== '' &&
      ['calories', 'protein', 'carbs', 'fat'].every((k) => Number.isFinite(f[k]) && f[k] >= 0) &&
      f.source === 'common' &&
      typeof f.tags === 'string' && f.tags.trim() !== '' && f.tags === f.tags.toLowerCase());
    assert.deepEqual(bad, []);
  });

  test('optional nutrients are a non-negative number or absent — never NaN or a string', () => {
    const bad = failures((f) => OPTIONAL.every((k) => f[k] === undefined || f[k] === null || (Number.isFinite(f[k]) && f[k] >= 0)));
    assert.deepEqual(bad, []);
  });

  test('no duplicate names (case, accents and punctuation ignored)', () => {
    const seen = new Map();
    const dups = [];
    for (const f of COMMON_FOODS) {
      const k = key(f.name);
      if (seen.has(k)) dups.push(`${seen.get(k)} / ${f.name}`);
      else seen.set(k, f.name);
    }
    assert.deepEqual(dups, []);
  });

  test('parts never exceed their whole: added sugar ≤ carbs, fiber ≤ carbs, sat fat ≤ fat', () => {
    const eps = 0.01;
    assert.deepEqual(failures((f) => f.addedSugars == null || f.addedSugars <= f.carbs + eps), [], 'addedSugars > carbs');
    assert.deepEqual(failures((f) => f.fiber == null || f.fiber <= f.carbs + eps), [], 'fiber > carbs');
    assert.deepEqual(failures((f) => f.saturatedFat == null || f.saturatedFat <= f.fat + eps), [], 'saturatedFat > fat');
  });

  test('calories roughly match 4·protein + 4·carbs + 9·fat (alcohol exempt)', () => {
    const bad = COMMON_FOODS
      .filter((f) => !isAlcohol(f))
      .filter((f) => {
        const est = 4 * f.protein + 4 * f.carbs + 9 * f.fat;
        return Math.abs(f.calories - est) > Math.max(25, 0.2 * f.calories);
      })
      .map((f) => `${f.name}: ${f.calories} kcal vs ${Math.round(4 * f.protein + 4 * f.carbs + 9 * f.fat)} from macros`);
    assert.deepEqual(bad, []);
  });

  test('sodium stays in a plausible range for a single serving', () => {
    assert.deepEqual(failures((f) => f.sodium == null || f.sodium <= 4000), []);
  });

  test('whole fruit carries no ADDED sugar (its sugar is natural)', () => {
    const processed = ['dried', 'juice', 'smoothie', 'bowl', 'parfait', 'mix', 'snack', 'dessert', 'pie', 'spread'];
    const bad = COMMON_FOODS
      .filter((f) => words(f.tags).has('fruit') && !processed.some((w) => words(f.tags).has(w)))
      .filter((f) => f.addedSugars != null && f.addedSugars > 0)
      .map((f) => `${f.name}: ${f.addedSugars} g`);
    assert.deepEqual(bad, []);
  });
});
