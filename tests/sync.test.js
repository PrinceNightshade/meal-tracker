// tests/sync.test.js — unsynced-change tracking, cloud merge, days cache
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetStorage } from './setup.js';
import * as store from '../js/store.js';
import { formatMacroLine, todayStr, shiftDate } from '../js/ui.js';

const food = (name) => ({ name, calories: 100, protein: 10, carbs: 5, fat: 2, servings: 1 });
const cloudDay = (name, updatedAt) => {
  const d = { meals: { breakfast: [{ ...food(name), id: name }], lunch: [], dinner: [], snacks: [] } };
  if (updatedAt !== undefined) d.updatedAt = updatedAt;
  return d;
};
const names = (date) => store.getDay(date).meals.breakfast.map(f => f.name);

describe('dirty tracking', () => {
  beforeEach(resetStorage);

  it('marks and clears with a matching token', () => {
    const t = store.markDirty('weight');
    assert.equal(store.isDirty('weight'), true);
    store.clearDirty('weight', t);
    assert.equal(store.isDirty('weight'), false);
  });

  it('an older push finishing late does not clear a newer mark', () => {
    const older = store.markDirty('goals');
    store.markDirty('goals');
    store.clearDirty('goals', older);
    assert.equal(store.isDirty('goals'), true);
  });

  it('clears unconditionally without a token', () => {
    store.markDirty('myfoods');
    store.clearDirty('myfoods');
    assert.equal(store.isDirty('myfoods'), false);
  });
});

describe('mergeCloudDays', () => {
  beforeEach(resetStorage);

  it('keeps an unconfirmed local day instead of the older cloud copy, and asks to re-push it', () => {
    store.addFoodToMeal('2026-11-10', 'breakfast', food('local eggs'));
    store.markDirty('day:2026-11-10');
    const toPush = store.mergeCloudDays({ '2026-11-10': cloudDay('stale cloud', 1000) });
    assert.deepEqual(names('2026-11-10'), ['local eggs']);
    assert.deepEqual(toPush, ['2026-11-10']);
    assert.equal(store.isDirty('day:2026-11-10'), true);
  });

  it('keeps an unconfirmed local day over a legacy cloud day with no timestamp', () => {
    store.addFoodToMeal('2026-11-10', 'breakfast', food('local eggs'));
    store.markDirty('day:2026-11-10');
    store.mergeCloudDays({ '2026-11-10': cloudDay('legacy cloud') });
    assert.deepEqual(names('2026-11-10'), ['local eggs']);
  });

  it('takes the cloud copy when the local day is not dirty', () => {
    store.addFoodToMeal('2026-11-10', 'breakfast', food('local eggs'));
    const toPush = store.mergeCloudDays({ '2026-11-10': cloudDay('from laptop', 1000) });
    assert.deepEqual(names('2026-11-10'), ['from laptop']);
    assert.deepEqual(toPush, []);
  });

  it('takes a newer cloud copy even over a dirty local day, and drops the mark', () => {
    store.addFoodToMeal('2026-11-10', 'breakfast', food('local eggs'));
    store.markDirty('day:2026-11-10');
    store.mergeCloudDays({ '2026-11-10': cloudDay('newer elsewhere', Date.now() + 60000) });
    assert.deepEqual(names('2026-11-10'), ['newer elsewhere']);
    assert.equal(store.isDirty('day:2026-11-10'), false);
  });

  it('re-pushes a dirty local day the cloud has never seen', () => {
    store.addFoodToMeal('2026-11-09', 'breakfast', food('offline oats'));
    store.markDirty('day:2026-11-09');
    const toPush = store.mergeCloudDays({ '2026-11-10': cloudDay('cloud', 1000) });
    assert.deepEqual(toPush, ['2026-11-09']);
    assert.deepEqual(names('2026-11-09'), ['offline oats']);
    assert.deepEqual(names('2026-11-10'), ['cloud']);
  });

  it('adds cloud-only days without touching other local days', () => {
    store.addFoodToMeal('2026-11-08', 'breakfast', food('local only'));
    store.mergeCloudDays({ '2026-11-10': cloudDay('cloud', 1000) });
    assert.deepEqual(names('2026-11-08'), ['local only']);
    assert.deepEqual(names('2026-11-10'), ['cloud']);
  });
});

describe('days store', () => {
  beforeEach(resetStorage);

  it('stamps updatedAt on local saves', () => {
    const before = Date.now();
    store.addFoodToMeal('2026-11-10', 'lunch', food('soup'));
    assert.ok(store.getDay('2026-11-10').updatedAt >= before);
  });

  it('getDay returns a copy — mutating it without saving changes nothing', () => {
    store.addFoodToMeal('2026-11-10', 'lunch', food('soup'));
    store.getDay('2026-11-10').meals.lunch.push(food('ghost'));
    assert.equal(store.getDay('2026-11-10').meals.lunch.length, 1);
  });

  it('sees a direct write to the stored value (other tab)', () => {
    store.addFoodToMeal('2026-11-10', 'lunch', food('soup'));
    localStorage.setItem('mt_days', JSON.stringify({ '2026-11-10': cloudDay('other tab') }));
    assert.deepEqual(names('2026-11-10'), ['other tab']);
  });

  it('reports a failed write instead of swallowing it', () => {
    let reported = null;
    store.setStorageErrorHandler(e => { reported = e; });
    const real = localStorage.setItem;
    localStorage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
    try { store.addFoodToMeal('2026-11-10', 'lunch', food('soup')); } finally { localStorage.setItem = real; store.setStorageErrorHandler(null); }
    assert.equal(reported?.name, 'QuotaExceededError');
  });
});

describe('getStreak uses local dates', () => {
  beforeEach(resetStorage);

  it('counts consecutive local days and lets today be empty', () => {
    const today = todayStr();
    store.addFoodToMeal(shiftDate(today, -1), 'dinner', food('a'));
    store.addFoodToMeal(shiftDate(today, -2), 'dinner', food('b'));
    assert.equal(store.getStreak(), 2);
    store.addFoodToMeal(today, 'breakfast', food('c'));
    assert.equal(store.getStreak(), 3);
  });
});

describe('formatMacroLine', () => {
  it('rounds long per-serving fractions', () => {
    assert.equal(
      formatMacroLine({ calories: 258.46153846153845, protein: 47.69230769230769, carbs: 0, fat: 5.384615384615384 }),
      '258 cal · 48p · 0c · 5f',
    );
  });
  it('treats missing values as 0', () => {
    assert.equal(formatMacroLine({ calories: 90 }), '90 cal · 0p · 0c · 0f');
  });
});

describe('one device, two accounts', () => {
  beforeEach(resetStorage);

  it('erases the previous account\'s data when someone else signs in, keeping the theme', () => {
    localStorage.setItem('mt_theme', 'dark');
    store.claimLocalData('alice');
    store.addFoodToMeal('2026-12-20', 'breakfast', food('alice eggs'));
    store.addGlucoseReading({ value: 120, type: 'dinner', ts: 1 });
    store.markDirty('day:2026-12-20');
    assert.equal(store.claimLocalData('bob'), true);
    assert.deepEqual(names('2026-12-20'), []);
    assert.deepEqual(store.getGlucoseReadings(), []);
    assert.deepEqual(store.getDirty(), {}); // nothing of Alice's left to push as Bob
    assert.equal(localStorage.getItem('mt_theme'), 'dark');
  });

  it('keeps data for the same account, and data logged before anyone signed in', () => {
    store.addFoodToMeal('2026-12-20', 'breakfast', food('eggs'));
    assert.equal(store.claimLocalData('alice'), false);
    assert.equal(store.claimLocalData('alice'), false);
    assert.deepEqual(names('2026-12-20'), ['eggs']);
  });

  it('wipeLocalData leaves only the look-and-feel choices', () => {
    localStorage.setItem('mt_accent', 'x');
    localStorage.setItem('mt_usage_2026-12-20', '[]');
    store.saveWeight('2026-12-20', 180);
    store.wipeLocalData();
    assert.equal(localStorage.length, 1);
  });
});
