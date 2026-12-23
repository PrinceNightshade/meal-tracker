// Evaluates firestore.rules on Google's rules engine: can one signed-in user
// reach another user's data? Nothing is published and no real data is read.
// Needs the Firebase CLI installed and signed in: node tools/check-rules.mjs
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PROJECT = 'meal-tracker-f3bea';
const root = execSync('npm root -g').toString().trim();
const require = createRequire(`${root}/firebase-tools/package.json`);
const auth = require('./lib/auth');
const { requireAuth } = require('./lib/requireAuth');
const { Client } = require('./lib/apiv2');

const DOCS = ['data/profile', 'data/goals', 'data/weight', 'data/glucose', 'data/myfoods', 'data/favorites',
  'days/2026-12-20', 'usage/2026-12-20_dev', 'errors/dev'];
const METHODS = ['get', 'list', 'create', 'update', 'delete'];
const TOP = ['aiQuota/alice', 'aiCache/x', 'aiFillCache/x', 'aiUsage/2026-12-20', 'anything/x', 'users/alice'];

const cases = [];
const add = (label, uid, path, method, expectation) => cases.push({
  label: `${label}: ${method} ${path}`,
  test: {
    expectation,
    request: {
      auth: uid ? { uid, token: {} } : null,
      method, path: `/databases/(default)/documents/${path}`, time: new Date().toISOString(),
    },
  },
});
for (const method of METHODS) {
  for (const d of DOCS) {
    add('owner', 'alice', `users/alice/${d}`, method, 'ALLOW');
    add('OTHER USER', 'mallory', `users/alice/${d}`, method, 'DENY');
    add('signed out', null, `users/alice/${d}`, method, 'DENY');
  }
  for (const p of TOP) {
    add('other user', 'mallory', p, method, 'DENY');
    add('signed out', null, p, method, 'DENY');
  }
  for (const p of TOP.slice(0, 5)) add('server-only', 'alice', p, method, 'DENY');
}

const options = { project: PROJECT, projectId: PROJECT };
auth.setActiveAccount(options, auth.getGlobalDefaultAccount());
await requireAuth(options);
const client = new Client({ urlPrefix: 'https://firebaserules.googleapis.com', apiVersion: 'v1' });
const content = readFileSync(fileURLToPath(new URL('../firestore.rules', import.meta.url)), 'utf8');
let failed = 0;
let ran = 0;
for (let i = 0; i < cases.length; i += 50) {
  const batch = cases.slice(i, i + 50);
  const { body } = await client.post(`/projects/${PROJECT}:test`, {
    source: { files: [{ name: 'firestore.rules', content }] },
    testSuite: { testCases: batch.map(c => c.test) },
  });
  if (body.issues?.length) { console.error('Rules problem:', JSON.stringify(body.issues, null, 2)); process.exit(1); }
  const results = body.testResults || [];
  if (results.length !== batch.length) { console.error(`Expected ${batch.length} results, got ${results.length}`); process.exit(1); }
  results.forEach((r, k) => { ran++; if (r.state !== 'SUCCESS') { failed++; console.error('FAIL', batch[k].label); } });
}
console.log(`${ran - failed} of ${ran} checks passed`);
process.exit(failed ? 1 : 0);
