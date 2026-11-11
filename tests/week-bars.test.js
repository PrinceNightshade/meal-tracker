// tests/week-bars.test.js — 7-day bar classification for the Trends view
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import './setup.js';
import { getWeekBars } from '../js/ui.js';

const goals = { protein: 150, fiberGoal: 30, sodiumGoal: 2300 };
const day = (date, totals) => ({ date, logged: !!totals, totals: totals || {} });
const row = (rows, key) => rows.find(r => r.key === key);

describe('getWeekBars', () => {
  const days = [
    day('2026-11-05', { protein: 160, fiber: 31, sodium: 2600 }),
    day('2026-11-06', { protein: 90, fiber: 12, sodium: 1800 }),
    day('2026-11-07', null),
    day('2026-11-08', { protein: 150, fiber: 29.9, sodium: 1500, sodiumIncomplete: true }),
    day('2026-11-09', { protein: 120, fiber: 30, sodium: 3100, sodiumIncomplete: true }),
  ];
  const rows = getWeekBars(days, goals);

  it('counts protein and fiber hits over logged days only', () => {
    assert.equal(row(rows, 'protein').summary, 'HIT 2 OF 4');
    assert.equal(row(rows, 'fiber').summary, 'HIT 2 OF 4');
    assert.deepEqual(row(rows, 'protein').bars.map(b => b.state), ['hit', 'miss', 'empty', 'hit', 'miss']);
  });

  it('an unlogged day is empty, never a zero bar', () => {
    const b = row(rows, 'sodium').bars[2];
    assert.equal(b.state, 'empty');
    assert.equal(b.value, null);
  });

  it('sodium: over counts even on partial data; under on partial data is unknown, not good', () => {
    assert.deepEqual(row(rows, 'sodium').bars.map(b => b.state), ['over', 'under', 'empty', 'unknown', 'over']);
    assert.equal(row(rows, 'sodium').summary, 'OVER 2 OF 4');
    assert.equal(row(rows, 'sodium').warn, false);
  });

  it('flags sodium when over on 3+ days', () => {
    const hot = getWeekBars([1, 2, 3].map(i => day(`2026-11-0${i}`, { protein: 0, fiber: 0, sodium: 2400 })), goals);
    assert.equal(row(hot, 'sodium').warn, true);
    assert.equal(row(hot, 'protein').warn, false);
  });

  it('bars and the goal line stay within 0-100%', () => {
    for (const r of rows) {
      assert.ok(r.goalPct > 0 && r.goalPct <= 100);
      for (const b of r.bars) assert.ok(b.pct >= 0 && b.pct <= 100);
    }
  });

  it('says so when nothing was logged', () => {
    const none = getWeekBars([day('2026-11-01', null)], goals);
    assert.equal(row(none, 'protein').summary, 'NO DAYS LOGGED');
  });

  it('falls back to default goals', () => {
    const r = getWeekBars([day('2026-11-01', { protein: 150, fiber: 30, sodium: 2301 })], {});
    assert.deepEqual(r.map(x => x.bars[0].state), ['hit', 'hit', 'over']);
  });
});
