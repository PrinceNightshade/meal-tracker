// tests/account.test.js — account deletion and the AI spending caps (functions/lib)
import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const account = require('../functions/lib/account.js');
const ai = require('../functions/lib/ai-lookup.js');

const NOW = Date.parse('2026-12-22T12:00:00Z');
const D = '2026-12-22';

function fakes({ failData = false } = {}) {
  const log = [];
  const ref = (path) => ({ path, doc: (id) => ref(`${path}/${id}`), delete: async () => log.push(`doc ${path}`) });
  return {
    log,
    db: {
      collection: (name) => ref(name),
      recursiveDelete: async (r) => { if (failData) throw new Error('down'); log.push(`tree ${r.path}`); },
    },
    auth: { deleteUser: async (uid) => log.push(`auth ${uid}`) },
  };
}

describe('account deletion', () => {
  test('erases only that user, and the sign-in last', async () => {
    const f = fakes();
    await account.deleteAccountData({ ...f, uid: 'alice' });
    assert.deepEqual(f.log, ['tree users/alice', 'doc aiQuota/alice', 'auth alice']);
  });
  test('keeps the sign-in when erasing data fails, so the user can retry', async () => {
    const f = fakes({ failData: true });
    await assert.rejects(account.deleteAccountData({ ...f, uid: 'alice' }));
    assert.deepEqual(f.log, []);
  });
  test('refuses an empty or path-like uid (would delete more than one user)', async () => {
    for (const uid of ['', undefined, null, 'a/b']) {
      const f = fakes();
      await assert.rejects(account.deleteAccountData({ ...f, uid }));
      assert.deepEqual(f.log, []);
    }
  });
  test('needs a sign-in from the last five minutes', () => {
    const s = NOW / 1000;
    assert.equal(account.isRecentSignIn({ auth_time: s - 60 }, NOW), true);
    assert.equal(account.isRecentSignIn({ auth_time: s - 301 }, NOW), false);
    assert.equal(account.isRecentSignIn({ auth_time: s + 3600 }, NOW), false);
    assert.equal(account.isRecentSignIn({}, NOW), false);
    assert.equal(account.isRecentSignIn(null, NOW), false);
  });
});

describe('AI caps', () => {
  test('one lookup counts against both the user and everyone', () => {
    const r = ai.reserveBoth(undefined, undefined, D);
    assert.equal(r.allowed, true);
    assert.equal(r.user.count, 1);
    assert.equal(r.global.count, 1);
  });
  test('fresh accounts are refused once the shared cap is reached', () => {
    const r = ai.reserveBoth(undefined, { date: D, count: ai.GLOBAL_DAILY_CAP }, D);
    assert.equal(r.allowed, false);
    assert.equal(r.reason, 'global');
  });
  test('a user at their own cap is refused without touching the shared count', () => {
    const r = ai.reserveBoth({ date: D, count: ai.DAILY_CAP }, { date: D, count: 5 }, D);
    assert.equal(r.reason, 'user');
  });
  test('warns once, at 80% of the shared cap', () => {
    const at = (count) => ai.reserveBoth(undefined, { date: D, count }, D, { globalCap: 10 }).warn;
    assert.deepEqual([6, 7, 8].map(at), [false, true, false]);
  });
  test('a failure is refunded only when it cost nothing', () => {
    assert.equal(ai.shouldRefund(true, { inputTokens: 0, outputTokens: 0, webSearches: 0 }), true);
    assert.equal(ai.shouldRefund(true, { inputTokens: 900, outputTokens: 0, webSearches: 0 }), false);
    assert.equal(ai.shouldRefund(false, { inputTokens: 0, outputTokens: 0, webSearches: 0 }), false);
  });
});
