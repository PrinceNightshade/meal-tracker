// tests/glucose.test.js — GDM food ↔ blood sugar learning (js/glucose.js)
import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import * as glu from '../js/glucose.js';

const T = { fasting: 95, postMeal: 140, window: 1 };

// Local-time timestamp for a date + "HH:MM".
const at = (date, hm) => {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = hm.split(':').map(Number);
  return new Date(y, m - 1, d, h, min).getTime();
};

const food = (name, carbs, extra = {}) => ({ name, carbs, servings: 1, ...extra });

// Build days + readings: each entry = one dinner and the reading 1h later.
function scenario(entries) {
  const days = {};
  const readings = [];
  entries.forEach((e, i) => {
    const date = `2026-12-${String(i + 1).padStart(2, '0')}`;
    const eaten = at(date, '18:30');
    days[date] = { meals: { breakfast: [], lunch: [], dinner: e.foods.map(f => ({ ...f, eatenAt: eaten })), snacks: [] } };
    readings.push({ id: `r${i}`, type: 'dinner', value: e.value, ts: eaten + 65 * 60000 });
  });
  const getDay = (d) => days[d] || { meals: { breakfast: [], lunch: [], dinner: [], snacks: [] } };
  return { days, readings, getDay };
}

describe('pairing', () => {
  test('pairs an after-dinner reading with that day\'s dinner and reports minutes after', () => {
    const { readings, getDay } = scenario([{ foods: [food('White rice', 45), food('Chicken', 2)], value: 152 }]);
    const p = glu.pairReading(readings[0], getDay, T);
    assert.equal(p.mealType, 'dinner');
    assert.equal(p.minutesAfter, 65);
    assert.equal(p.high, true);
    assert.equal(p.foods[0].name, 'White rice');
    assert.ok(p.foods[0].share > 0.9);
  });

  test('a reading taken before the meal (or > 4h after) is not paired', () => {
    const { days, getDay } = scenario([{ foods: [food('Rice', 45)], value: 120 }]);
    const date = Object.keys(days)[0];
    assert.equal(glu.pairReading({ type: 'dinner', value: 120, ts: at(date, '18:00') }, getDay, T), null);
    assert.equal(glu.pairReading({ type: 'dinner', value: 120, ts: at(date, '23:30') }, getDay, T), null);
  });

  test('foods without eatenAt fall back to same day + same meal', () => {
    const getDay = () => ({ meals: { breakfast: [food('Bagel', 48)], lunch: [], dinner: [], snacks: [] } });
    const p = glu.pairReading({ type: 'breakfast', value: 150, ts: at('2026-12-01', '09:00') }, getDay, T);
    assert.equal(p.mealType, 'breakfast');
    assert.equal(p.minutesAfter, null);
  });

  test('fasting readings and empty meals never pair', () => {
    const { readings, getDay } = scenario([{ foods: [food('Rice', 45)], value: 120 }]);
    assert.equal(glu.pairReading({ ...readings[0], type: 'fasting' }, getDay, T), null);
    assert.equal(glu.pairReading({ ...readings[0], type: 'lunch' }, getDay, T), null);
  });

  test('pairAll keeps one reading per meal: the first after eating', () => {
    const { readings, getDay } = scenario([{ foods: [food('Rice', 45)], value: 150 }]);
    const later = { ...readings[0], id: 'later', value: 110, ts: readings[0].ts + 60 * 60000 };
    const pairs = glu.pairAll([later, readings[0]], getDay, T);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].reading.value, 150);
  });

  test('snack readings pair with the snacks bucket', () => {
    assert.equal(glu.mealTypeForReading('snack'), 'snacks');
    assert.equal(glu.readingTypeForMeal('snacks'), 'snack');
    assert.equal(glu.mealTypeForReading('fasting'), null);
  });
});

describe('in range', () => {
  test('strictly under target is in range; exactly at target is high', () => {
    assert.equal(glu.isInRange({ type: 'dinner', value: 139 }, T), true);
    assert.equal(glu.isInRange({ type: 'dinner', value: 140 }, T), false);
    assert.equal(glu.isInRange({ type: 'fasting', value: 94 }, T), true);
    assert.equal(glu.isInRange({ type: 'fasting', value: 95 }, T), false);
  });
});

describe('low and very high readings', () => {
  test('a low reading is never in range, at any meal or fasting', () => {
    for (const type of glu.GLUCOSE_TYPES) {
      for (const value of [30, 45, 55, 69]) {
        assert.equal(glu.isInRange({ type, value }, T), false, `${type} ${value}`);
        assert.equal(glu.isHigh({ type, value }, T), false);
        assert.equal(glu.statusOf({ type, value }, T), 'low');
      }
      assert.equal(glu.statusOf({ type, value: 70 }, T), 'good');
    }
  });
  test('guidance appears for low and very high readings only, and points to the care team', () => {
    assert.equal(glu.guidanceFor({ value: 69 }).level, 'low');
    assert.equal(glu.guidanceFor({ value: 53 }).level, 'urgent');
    assert.equal(glu.guidanceFor({ value: 200 }).level, 'urgent');
    for (const v of [70, 95, 139, 140, 199]) assert.equal(glu.guidanceFor({ value: v }), null);
    for (const v of [69, 53, 200]) assert.match(glu.guidanceFor({ value: v }).body, /care team/);
  });
  test('a food followed by a low is never called in range or offered as a comparison', () => {
    const rice = Array.from({ length: 4 }, () => ({ foods: [food('White rice', 45)], value: 160 }));
    const soup = [100, 105, 110, 108, 112, 60].map(value => ({ foods: [food('Lentil soup', 30)], value }));
    const { readings, getDay } = scenario([...rice, ...soup]);
    const learned = glu.learnFoods(glu.pairAll(readings, getDay, T));
    assert.equal(learned['lentil soup'].low, 1);
    assert.equal(learned['lentil soup'].verdict, 'mixed');
    assert.equal(glu.insightFor('White rice', 'dinner', learned).compare, null);
  });
  test('summarize counts lows and leaves them out of the in-range share', () => {
    const s = glu.summarize([{ type: 'dinner', value: 55 }, { type: 'dinner', value: 120 }], T);
    assert.equal(s.low, 1);
    assert.equal(s.inRangePct, 50);
  });
});

describe('learning', () => {
  const riceWeek = [
    { foods: [food('White rice', 45), food('Chicken tikka masala', 18)], value: 152 },
    { foods: [food('White rice', 45), food('Salmon', 0)], value: 161 },
    { foods: [food('White rice', 45)], value: 138 },
    { foods: [food('white rice ', 45), food('Broccoli', 6)], value: 149 },
    { foods: [food('White Rice', 45)], value: 158 },
    { foods: [food('Quinoa', 39), food('Salmon', 0)], value: 124 },
    { foods: [food('Quinoa', 39)], value: 118 },
    { foods: [food('Quinoa', 39)], value: 121 },
    { foods: [food('Quinoa', 39)], value: 119 },
  ];

  test('credits the main carb source, not the sides it was eaten with', () => {
    const { readings, getDay } = scenario(riceWeek);
    const learned = glu.learnFoods(glu.pairAll(readings, getDay, T));
    assert.ok(learned['white rice']);
    assert.equal(learned['salmon'], undefined);              // 0 carbs
    assert.equal(learned['broccoli'], undefined);            // 6 g vs 45 g
    assert.equal(learned['chicken tikka masala'], undefined); // 18 g vs 45 g
  });

  test('a side next to a lower-carb main does not borrow its verdict', () => {
    // 18 g tikka is 32% of a quinoa plate, but under half of quinoa's 39 g.
    const s2 = scenario([0, 1, 2, 3].map(() => ({ foods: [food('Quinoa', 39), food('Tikka masala', 18)], value: 120 })));
    const learned = glu.learnFoods(glu.pairAll(s2.readings, s2.getDay, T));
    assert.equal(learned['tikka masala'], undefined);
    assert.equal(learned['quinoa'].verdict, 'good');
  });

  test('co-leads (≥ half the top food\'s carbs) are both credited', () => {
    const p = { foods: glu.carbShares([food('Rice', 45), food('Naan', 30), food('Dal', 12)]) };
    assert.deepEqual(glu.creditedFoods(p).map(f => f.name), ['Rice', 'Naan']);
  });

  test('name variants merge; 4 of 5 high → runs high', () => {
    const { readings, getDay } = scenario(riceWeek);
    const rice = glu.learnFoods(glu.pairAll(readings, getDay, T))['white rice'];
    assert.equal(rice.n, 5);
    assert.equal(rice.high, 4);
    assert.equal(rice.verdict, 'high');
    assert.equal(rice.mainMeal, 'dinner');
    assert.equal(rice.avg, Math.round((152 + 161 + 138 + 149 + 158) / 5));
  });

  test('4 of 4 in range → keeps you in range; fewer than 4 → learning', () => {
    const { readings, getDay } = scenario(riceWeek);
    const learned = glu.learnFoods(glu.pairAll(readings, getDay, T));
    assert.equal(learned['quinoa'].verdict, 'good');
    const few = scenario(riceWeek.slice(0, 3));
    const l2 = glu.learnFoods(glu.pairAll(few.readings, few.getDay, T));
    assert.equal(l2['white rice'].verdict, 'learning');
  });

  test('a split record is "mixed" and makes no claim', () => {
    assert.equal(glu.verdictFor({ n: 4, high: 2, inRange: 2 }), 'mixed');
  });

  test('insightFor: high food is shown beside one from her own history at the same meal', () => {
    const { readings, getDay } = scenario(riceWeek);
    const learned = glu.learnFoods(glu.pairAll(readings, getDay, T));
    const ins = glu.insightFor('White rice', 'dinner', learned);
    assert.equal(ins.kind, 'high');
    assert.equal(ins.compare.name, 'Quinoa');
    assert.equal(glu.insightFor('White rice', 'breakfast', learned).compare, null); // nothing known at breakfast
    assert.equal(glu.insightFor('Quinoa', 'dinner', learned), null);             // good foods stay quiet
    assert.equal(glu.insightFor('Pizza', 'dinner', learned), null);              // never seen
  });

  test('insightFor reports learning progress below the threshold', () => {
    const few = scenario(riceWeek.slice(0, 2));
    const learned = glu.learnFoods(glu.pairAll(few.readings, few.getDay, T));
    const ins = glu.insightFor('White rice', 'dinner', learned);
    assert.equal(ins.kind, 'learning');
    assert.equal(ins.rec.n, 2);
  });

  test('groupLearned sorts each list', () => {
    const { readings, getDay } = scenario(riceWeek);
    const g = glu.groupLearned(glu.learnFoods(glu.pairAll(readings, getDay, T)));
    assert.deepEqual(g.high.map(r => r.key), ['white rice']);
    assert.deepEqual(g.good.map(r => r.key), ['quinoa']);
  });
});

describe('summary + helpers', () => {
  test('summarize splits fasting from after-meal averages', () => {
    const s = glu.summarize([
      { type: 'fasting', value: 90 }, { type: 'fasting', value: 88 },
      { type: 'dinner', value: 150 }, { type: 'lunch', value: 110 },
    ], T);
    assert.equal(s.count, 4);
    assert.equal(s.inRange, 3);
    assert.equal(s.inRangePct, 75);
    assert.equal(s.avgFasting, 89);
    assert.equal(s.avgPostMeal, 130);
    assert.equal(glu.summarize([], T), null);
  });

  test('mealTime is the earliest eatenAt', () => {
    assert.equal(glu.mealTime([{ eatenAt: 300 }, { eatenAt: 100 }, {}]), 100);
    assert.equal(glu.mealTime([{}]), null);
  });

  test('suggestType follows the time of day', () => {
    assert.equal(glu.suggestType(at('2026-12-01', '07:30')), 'fasting');
    assert.equal(glu.suggestType(at('2026-12-01', '13:00')), 'lunch');
    assert.equal(glu.suggestType(at('2026-12-01', '19:45')), 'dinner');
  });

  test('exifDateTaken reads DateTimeOriginal from a minimal JPEG', () => {
    // SOI, APP1 "Exif\\0\\0", big-endian TIFF, IFD0 → ExifIFD → 0x9003 ASCII date.
    const date = '2026:12:16 18:42:05\0';
    const bytes = [];
    const u16 = (n) => bytes.push((n >> 8) & 255, n & 255);
    const u32 = (n) => bytes.push((n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
    // TIFF block (offsets relative to its start)
    const tiff = [];
    const t16 = (n) => tiff.push((n >> 8) & 255, n & 255);
    const t32 = (n) => tiff.push((n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255);
    t16(0x4D4D); t16(42); t32(8);                     // header, IFD0 at 8
    t16(1); t16(0x8769); t16(4); t32(1); t32(26); t32(0); // IFD0: ExifIFD pointer → 26
    t16(1); t16(0x9003); t16(2); t32(20); t32(44); t32(0); // ExifIFD: DateTimeOriginal at 44
    for (const ch of date) tiff.push(ch.charCodeAt(0));
    u16(0xFFD8); u16(0xFFE1); u16(2 + 6 + tiff.length);
    u32(0x45786966); u16(0);
    bytes.push(...tiff);
    u16(0xFFD9);
    const t = glu.exifDateTaken(new Uint8Array(bytes).buffer);
    assert.equal(t, new Date(2026, 11, 16, 18, 42, 5).getTime());
    assert.equal(glu.exifDateTaken(new Uint8Array([1, 2, 3, 4]).buffer), null);
  });
});

describe('a reading is judged by when it was taken', () => {
  const D = '2026-12-01';
  const T2 = { fasting: 95, postMeal: 120, window: 2 };
  const day = (meals) => () => ({ meals: { breakfast: [], lunch: [], dinner: [], snacks: [], ...meals } });
  const lunch = day({ lunch: [food('Bagel', 48, { eatenAt: at(D, '12:00') })] });
  const st = (value, hm, targets = T, getDay = lunch, type = 'lunch') =>
    glu.statusOf(glu.timeReading({ value, type, ts: at(D, hm) }, getDay, targets), targets);

  test('a normal number is in range only at the test time', () => {
    assert.equal(st(120, '13:00'), 'good');
    assert.equal(st(120, '12:30'), 'off');
    assert.equal(st(120, '14:15'), 'off');
    assert.equal(st(120, '17:30'), 'off'); // over 4 hours: no longer paired, still not in range
    assert.equal(st(110, '14:00', T2), 'good');
    assert.equal(st(110, '13:00', T2), 'off');
  });
  test('high and low still show at any time', () => {
    assert.equal(st(150, '15:00'), 'high');
    assert.equal(st(150, '12:30'), 'high');
    assert.equal(st(130, '13:00', T2), 'off');  // under the 1-hour number, too early for the 2-hour one
    assert.equal(st(145, '13:00', T2), 'high');
    for (const hm of ['12:30', '13:00', '15:00']) assert.equal(st(62, hm), 'low');
  });
  test('with no meal time to go by, the reading is taken as on schedule', () => {
    assert.equal(st(120, '13:00', T, day({})), 'good');
    assert.equal(st(120, '13:00', T, day({ lunch: [food('Bagel', 48)] })), 'good');
    assert.equal(st(120, '11:50'), 'good'); // food logged after the test
    assert.equal(st(90, '07:00', T, lunch, 'fasting'), 'good');
  });
  test('a snack reading follows the latest snack, not the first of the day', () => {
    const snacks = day({ snacks: [food('Apple', 25, { eatenAt: at(D, '10:00') }), food('Crackers', 20, { eatenAt: at(D, '15:00') })] });
    assert.equal(st(118, '16:00', T, snacks, 'snack'), 'good');
    const p = glu.pairReading({ value: 118, type: 'snack', ts: at(D, '16:00') }, snacks, T);
    assert.deepEqual(p.foods.map(f => f.name), ['Crackers']);
  });
  test('late highs and lows count against the share; late normal readings are left out', () => {
    const r = [[120, '13:00'], [150, '13:05'], [100, '15:30'], [160, '15:00'], [60, '15:10']]
      .map(([value, hm]) => glu.timeReading({ value, type: 'lunch', ts: at(D, hm) }, lunch, T));
    const s = glu.summarize(r, T);
    assert.equal(s.count, 5);
    assert.equal(s.inRangePct, 25);   // 1 of 4: on-time high, late high and late low all count
    assert.equal(s.avgPostMeal, 135); // the two on-time tests
    assert.equal(s.offTime, 1);
    assert.equal(s.low, 1);
    assert.equal(glu.summarize([r[2]], T).inRangePct, null); // nothing to judge: no 0% and no 100%
  });
  test('a low at any time after a food keeps it from being called in range', () => {
    const { readings, getDay } = scenario([100, 105, 110, 108].map(value => ({ foods: [food('Soup', 30)], value })));
    const late = { id: 'late', type: 'dinner', value: 58, ts: readings[0].ts + 2 * 36e5 };
    assert.equal(glu.learnFoods(glu.pairAll(readings, getDay, T)).soup.verdict, 'good');
    const rec = glu.learnFoods(glu.pairAll([...readings, late], getDay, T)).soup;
    assert.equal(rec.low, 1);
    assert.equal(rec.n, 4);
    assert.equal(rec.verdict, 'mixed');
  });
});
