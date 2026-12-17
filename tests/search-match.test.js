// tests/search-match.test.js — strong vs loose search matches (js/api.js)
import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import './setup.js';
import { isStrongMatch, partitionByMatch, queryTokens } from '../js/api.js';

describe('queryTokens', () => {
  test('drops filler words and punctuation, strips apostrophes', () => {
    assert.deepEqual(queryTokens("Trader Joe's chicken with rice"), ['trader', 'joes', 'chicken', 'rice']);
  });
});

describe('isStrongMatch', () => {
  test('every word must start a word of the name or brand', () => {
    assert.equal(isStrongMatch('mandarin chicken', { name: 'Mandarin Orange Chicken', brand: "Trader Joe's" }), true);
    assert.equal(isStrongMatch('tj mandarin chicken', { name: 'Chicken thigh, roasted' }), false);
    assert.equal(isStrongMatch('mandarin chicken', { name: 'Mandarin orange' }), false);
  });
  test('word prefixes count ("chick" → chicken)', () => {
    assert.equal(isStrongMatch('chick bre', { name: 'Chicken breast' }), true);
  });
  test("apostrophes and plurals don't break a match", () => {
    assert.equal(isStrongMatch('trader joes orange chicken', { name: 'Orange Chicken', brand: "Trader Joe's" }), true);
    assert.equal(isStrongMatch('eggs', { name: 'Egg, whole, boiled' }), true);
    assert.equal(isStrongMatch('tomatoes', { name: 'Tomato, raw' }), true);
  });
  test('matching is mid-word-safe: "ham" does not match "graham"', () => {
    assert.equal(isStrongMatch('ham', { name: 'Graham crackers' }), false);
  });
  test('a query of only filler words matches anything', () => {
    assert.equal(isStrongMatch('the', { name: 'Anything' }), true);
  });
});

describe('partitionByMatch', () => {
  test('keeps order within each group', () => {
    const foods = [
      { name: 'Chicken thigh' },
      { name: 'Pad thai, chicken' },
      { name: 'Thai iced tea' },
      { name: 'Chicken pad thai', brand: 'Generic' },
    ];
    const { strong, loose } = partitionByMatch('chicken pad thai', foods);
    assert.deepEqual(strong.map(f => f.name), ['Pad thai, chicken', 'Chicken pad thai']);
    assert.deepEqual(loose.map(f => f.name), ['Chicken thigh', 'Thai iced tea']);
  });
});
