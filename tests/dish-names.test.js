// Dishes are listed, found and learned under their own names, in any spelling or
// alphabet (js/named-dishes.js, js/text-key.js, searchCommonFoods).
import { test, describe, beforeEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import './setup.js';
import { textKey, matchKey, isSearchable } from '../js/text-key.js';
import { searchCommonFoods, isStrongMatch, findLowerSodiumSwap, normalizeFoodKey } from '../js/api.js';
import { COMMON_FOODS } from '../js/common-foods.js';
import { NAMED_DISHES } from '../js/named-dishes.js';
import { fileText } from '../tools/named-dishes.mjs';
import * as glu from '../js/glucose.js';
import * as store from '../js/store.js';
import ai from '../functions/lib/ai-lookup.js';

const top = (q) => (searchCommonFoods(q)[0] || {}).name;

describe('spelling variants open on the right dish', () => {
  const CASES = {
    'Pad Krapow (Thai basil chicken with rice)': [
      'ka prow', 'kaprow', 'krapow', 'kra pao', 'gaprao', 'pad kra prao', 'Pad Krapow', 'pad kaprao', 'phad kaphrao',
      'ผัดกะเพรา', 'กะเพรา', 'thai basil chicken', 'Thai chicken with basil and rice',
    ],
    'Pad See Ew (Thai soy sauce noodles with chicken)': ['pad see ew', 'pad siew', 'pad si io'],
    'Gaeng Keow Wan (Thai green curry with chicken)': ['green curry', 'gaeng khiao wan'],
    'Tom Yum Goong (Thai hot and sour shrimp soup)': ['tom yum', 'tom yam kung', 'ต้มยำกุ้ง'],
    'Larb Gai (Thai minced chicken salad)': ['larb', 'laab', 'ลาบ'],
    'Som Tam (Thai green papaya salad)': ['som tum', 'papaya salad', 'ส้มตำ'],
    'Pho (beef broth & noodles)': ['pho', 'phở', 'phở bò'],
    'Bánh Mì (Vietnamese pork sandwich)': ['banh mi', 'bánh mì', 'BÁNH MÌ'],
    'Bibimbap': ['bibimbap', '비빔밥'],
    'Kimchi': ['kimchi', 'kimchee', '김치'],
    'Tteokbokki (Korean spicy rice cakes)': ['tteokbokki', 'dukboki', '떡볶이'],
    'Adobo with rice (Filipino soy-vinegar braised meat)': ['adobo'],
    'Dal (Indian lentils)': ['dal', 'daal', 'dahl', 'दाल'],
    'Chicken Biryani': ['biryani', 'biriyani', 'बिरयानी'],
    'Saag Paneer': ['palak paneer'],
    'Ghormeh Sabzi': ['ghormeh sabzi', 'qormeh sabzi', 'قورمه سبزی'],
    'Kabab Koobideh': ['kubideh', 'کوبیده', 'كوبيده'], // the last is typed on an Arabic keyboard
    'Chicken Mole (Mexican chile-chocolate sauce)': ['mole', 'mole poblano'],
    'Tamale (chicken, pork or beef)': ['tamales'],
    'Moros y Cristianos (black beans and rice)': ['gallo pinto'],
    'Jollof Rice (West African tomato rice)': ['jollof', 'jellof'],
    'Pierogi (Polish filled dumplings)': ['pierogi', 'perogies', 'вареники'],
    'Golubtsi / Gołąbki (stuffed cabbage rolls)': ['golabki', 'gołąbki', 'голубцы'],
    'Dolma / Dolmades (stuffed grape leaves with rice)': ['dolma', 'dolmeh', 'stuffed grape leaves'],
  };
  for (const [name, spellings] of Object.entries(CASES)) {
    test(name, () => {
      for (const q of spellings) assert.equal(top(q), name, `"${q}"`);
    });
  }
});

describe('searchCommonFoods ranking', () => {
  test('a word start beats a match inside a word, which still counts', () => {
    const names = searchCommonFoods('melon').map((f) => f.name);
    assert.ok(names.indexOf('Cantaloupe') < names.indexOf('Watermelon'));
    assert.equal(top('cola'), 'Coke (12 oz can)');
  });
  test('the exact name comes first', () => {
    assert.equal(top('Bean & Cheese Burrito'), 'Bean & Cheese Burrito');
  });
  test('nothing meaningful typed → nothing', () => {
    assert.deepEqual(searchCommonFoods('  '), []);
    assert.deepEqual(searchCommonFoods('the'), []);
  });
});

describe('named dishes data', () => {
  test('js/named-dishes.js matches its sources (run: node tools/named-dishes.mjs)', () => {
    assert.equal(readFileSync(new URL('../js/named-dishes.js', import.meta.url), 'utf8'), fileText());
  });
  test('all are in COMMON_FOODS; unknown nutrients are left out, not zeroed', () => {
    const all = new Set(COMMON_FOODS);
    for (const d of NAMED_DISHES) {
      assert.ok(all.has(d), d.name);
      if ('sodium' in d) assert.ok(d.sodium > 0, d.name);
      assert.ok(!('addedSugars' in d), d.name);
    }
    for (const name of ['Ceviche', 'Chicken Biryani', 'Som Tam (Thai green papaya salad)']) {
      assert.equal(NAMED_DISHES.find((d) => d.name === name).sodium, undefined, name);
    }
  });
  test('never part of a lower-sodium swap', () => {
    const named = new Set(NAMED_DISHES.map((d) => d.name));
    for (const d of NAMED_DISHES) assert.equal(findLowerSodiumSwap(d), null, d.name);
    for (const f of COMMON_FOODS) {
      const swap = findLowerSodiumSwap(f);
      assert.ok(!swap || !named.has(swap.name), f.name);
    }
  });
});

describe('text keys', () => {
  test('accents and special Latin letters fold; other alphabets keep their letters', () => {
    assert.equal(textKey('Phở Bò'), 'pho bo');
    assert.equal(textKey('Bún Đậu'), 'bun dau');
    assert.equal(textKey('Coca‑Cola '), textKey('coca cola'));
    assert.equal(textKey('ผัดกะเพรา'), 'ผัดกะเพรา');
    const keys = ['ผัดกะเพรา', '비빔밥', '粥', 'قورمه سبزی', 'борщ'].map(normalizeFoodKey);
    assert.equal(new Set(keys).size, 5);
    assert.ok(keys.every(Boolean));
  });
  test('the Cloud Function’s copy agrees', () => {
    for (const s of ['Phở Bò', "Trader Joe's", 'Bún Đậu', 'ผัดกะเพรา chicken', 'Gołąbki', '김치찌개', 'كوبيده', 'Борщ', 'Crème brûlée', '¼ lb']) {
      assert.equal(ai.cacheKey(s), matchKey(s), s);
    }
  });
  test('two characters are enough where a dish fits in two', () => {
    assert.equal(isSearchable('김치'), true);
    assert.equal(isSearchable('拉麺'), true);
    assert.equal(isSearchable('pi'), false);
    assert.equal(isSearchable('pho'), true);
  });
  test('an online result has to match typed Thai to count as strong', () => {
    assert.equal(isStrongMatch('ผัดกะเพรา', { name: 'Snickers bar' }), false);
    assert.equal(isStrongMatch('กะเพรา', { name: 'ผัดกะเพราไก่' }), true);
  });
});

describe('blood sugar learning keeps dishes apart', () => {
  test('dishes named in other alphabets are separate foods', () => {
    const days = {};
    const readings = ['ผัดกะเพรา', '비빔밥', '粥', 'قورمه سبزی'].map((name, i) => {
      const d = `2026-12-1${i}`;
      days[d] = { meals: { lunch: [{ name, carbs: 50, servings: 1, eatenAt: new Date(`${d}T12:00`).getTime() }] } };
      return { id: d, value: 170, type: 'lunch', ts: new Date(`${d}T13:00`).getTime() };
    });
    const learned = Object.values(glu.learnFoods(glu.pairAll(readings, (d) => days[d])));
    assert.equal(learned.length, 4);
    assert.ok(learned.every((r) => r.n === 1 && r.verdict === 'learning'));
  });
});

describe('My Foods and history ignore accents too', () => {
  beforeEach(() => localStorage.clear());
  test('found without the accents, and with them', () => {
    store.saveMyFood({ name: 'Mom’s Phở Gà', calories: 400, protein: 25, carbs: 50, fat: 9 });
    assert.equal(store.searchMyFoods('pho ga').length, 1);
    assert.equal(store.searchMyFoods('moms phở').length, 1);
    assert.equal(store.searchMyFoods('…').length, 0);
    const day = store.getDay('2026-12-20');
    day.meals.dinner.push({ id: '1', name: 'Açaí với đậu', calories: 1, protein: 0, carbs: 0, fat: 0, servings: 1 });
    store.saveDay('2026-12-20', day);
    assert.equal(store.searchHistory('acai voi dau').length, 1);
    assert.equal(store.searchHistory('').length, 0);
  });
});
