// tests/sheet-jump.test.js — sheets must not change size while someone is tapping in
// them. Bottom sheets sized by their content grew upward, so a tap could land on a
// different food. The CSS rule depends on screen names set in app.js.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the add and edit sheets have a fixed height, keyed to the names app.js gives them', () => {
  const rule = read('css/style.css').match(/\.modal-content:has\(#modal-body:is\(([^)]+)\)\)\s*{\s*height:\s*92dvh/);
  assert.ok(rule, 'fixed-height rule missing from css/style.css');
  const names = [...rule[1].matchAll(/data-usage-surface="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(names, ['add-sheet', 'food-details']);
  const app = read('js/app.js');
  for (const n of names) assert.match(app, new RegExp(`setModalSurface\\([^)]*'${n}'`), `app.js no longer names a sheet "${n}"`);
});

test('the salty-food note keeps its space instead of appearing mid-edit', () => {
  assert.match(read('css/style.css'), /\.sodium-note--reserved\s*{\s*visibility:\s*hidden/);
  assert.match(read('js/app.js'), /classList\.add\('sodium-note--reserved'\)/);
});
