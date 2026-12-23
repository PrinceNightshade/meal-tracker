// tests/ai-lookup.test.js — pure helpers behind the aiFoodLookup Cloud Function
// (functions/lib/ai-lookup.js). No network, no Firebase, no Anthropic SDK.
import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import ai from '../functions/lib/ai-lookup.js';

// A tiny valid JPEG header (FF D8 FF E0 ...) padded so it passes the base64 length check.
const JPEG_B64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), Buffer.alloc(40, 1)]).toString('base64');
const PNG_B64 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString('base64');
const WEBP_B64 = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(30, 1)]).toString('base64');

describe('validateInput — text', () => {
  test('trims and accepts a normal query', () => {
    const r = ai.validateInput({ mode: 'text', query: '  Trader Joe\'s Mandarin Orange Chicken  ' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.value, { mode: 'text', query: "Trader Joe's Mandarin Orange Chicken" });
  });
  test('rejects too short, too long, and non-string', () => {
    assert.equal(ai.validateInput({ mode: 'text', query: ' a ' }).ok, false);
    assert.equal(ai.validateInput({ mode: 'text', query: 'x'.repeat(201) }).ok, false);
    assert.equal(ai.validateInput({ mode: 'text', query: 42 }).ok, false);
    assert.equal(ai.validateInput({ mode: 'text' }).ok, false);
  });
  test('accepts exactly 2 and 200 characters', () => {
    assert.equal(ai.validateInput({ mode: 'text', query: 'ab' }).ok, true);
    assert.equal(ai.validateInput({ mode: 'text', query: 'x'.repeat(200) }).ok, true);
  });
  test('collapses control characters and whitespace', () => {
    const r = ai.validateInput({ mode: 'text', query: 'big\n\tmac\u0000  burger' });
    assert.equal(r.value.query, 'big mac burger');
  });
  test('rejects unknown modes and bad bodies', () => {
    assert.equal(ai.validateInput({ mode: 'video' }).ok, false);
    assert.equal(ai.validateInput(null).ok, false);
    assert.equal(ai.validateInput(undefined).ok, false);
  });
});

describe('validateInput — photo', () => {
  test('accepts jpeg / png / webp that match their mediaType', () => {
    assert.equal(ai.validateInput({ mode: 'photo', image: JPEG_B64, mediaType: 'image/jpeg' }).ok, true);
    assert.equal(ai.validateInput({ mode: 'photo', image: PNG_B64, mediaType: 'image/png' }).ok, true);
    assert.equal(ai.validateInput({ mode: 'photo', image: WEBP_B64, mediaType: 'image/webp' }).ok, true);
  });
  test('rejects unsupported or mismatched mediaType', () => {
    assert.equal(ai.validateInput({ mode: 'photo', image: JPEG_B64, mediaType: 'image/gif' }).ok, false);
    assert.equal(ai.validateInput({ mode: 'photo', image: JPEG_B64, mediaType: 'image/png' }).ok, false);
  });
  test('rejects missing or non-base64 image', () => {
    assert.equal(ai.validateInput({ mode: 'photo', mediaType: 'image/jpeg' }).ok, false);
    assert.equal(ai.validateInput({ mode: 'photo', image: 'not base64 !!!', mediaType: 'image/jpeg' }).ok, false);
  });
  test('rejects images over ~5 MB decoded', () => {
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024 + 10, 1)]).toString('base64');
    const r = ai.validateInput({ mode: 'photo', image: big, mediaType: 'image/jpeg' });
    assert.equal(r.ok, false);
    assert.match(r.error, /too large/);
  });
  test('strips a data: URL prefix', () => {
    const r = ai.validateInput({ mode: 'photo', image: 'data:image/jpeg;base64,' + JPEG_B64, mediaType: 'image/jpeg' });
    assert.equal(r.ok, true);
    assert.equal(r.value.image, JPEG_B64);
  });
  test('hint: trimmed, kept, capped at 200 chars, omitted when empty', () => {
    const base = { mode: 'photo', image: JPEG_B64, mediaType: 'image/jpeg' };
    assert.equal(ai.validateInput({ ...base, hint: '  beef & veggie stew, about 1½ cups ' }).value.hint, 'beef & veggie stew, about 1½ cups');
    assert.equal(ai.validateInput({ ...base, hint: 'x'.repeat(500) }).value.hint.length, 200);
    assert.equal('hint' in ai.validateInput({ ...base, hint: '   ' }).value, false);
    assert.equal('hint' in ai.validateInput({ ...base, hint: 42 }).value, false);
    assert.equal('hint' in ai.validateInput(base).value, false);
  });
  test('hint is ignored in text mode', () => {
    const r = ai.validateInput({ mode: 'text', query: 'oatmeal', hint: 'whatever' });
    assert.equal('hint' in r.value, false);
  });
});

describe('request params', () => {
  const params = ai.buildRequestParams([ai.buildUserMessage({ mode: 'text', query: 'oatmeal' })]);

  test('model, effort, fallbacks, betas', () => {
    assert.equal(params.model, 'claude-sonnet-5-5');
    assert.deepEqual(params.output_config, { effort: 'medium' });
    assert.equal(params.fallbacks, 'default');
    assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
  });
  test('never sends sampling params or disabled thinking', () => {
    for (const k of ['temperature', 'top_p', 'top_k']) assert.equal(k in params, false, k);
    assert.equal('thinking' in params, false);
  });
  test('no structured-output format (incompatible with web-search citations)', () => {
    assert.equal('format' in params.output_config, false);
    assert.equal('output_format' in params, false);
  });
  test('tools: web search + strict report_nutrition; tool_choice auto (forced 400s)', () => {
    const web = params.tools.find((t) => t.name === 'web_search');
    assert.deepEqual(web, { type: 'web_search_20260209', name: 'web_search', max_uses: 3 });
    const rn = params.tools.find((t) => t.name === 'report_nutrition');
    assert.equal(rn.strict, true);
    assert.equal(rn.input_schema.additionalProperties, false);
    assert.deepEqual(params.tool_choice, { type: 'auto' });
  });
  test('report_nutrition schema: every item field required, nullable ones allow null', () => {
    const item = ai.REPORT_NUTRITION_TOOL.input_schema.properties.items.items;
    assert.equal(item.additionalProperties, false);
    assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
    for (const f of ['brand', 'fiber', 'sodium', 'saturatedFat', 'addedSugars', 'note']) {
      assert.ok(item.properties[f].type.includes('null'), `${f} nullable`);
    }
    for (const f of ['name', 'servingSize', 'servingUnit', 'calories', 'protein', 'carbs', 'fat']) {
      assert.ok(!JSON.stringify(item.properties[f]).includes('null'), `${f} not nullable`);
    }
    assert.deepEqual(item.properties.confidence.enum, ['high', 'medium', 'low']);
  });
  test('system prompt carries the key rules', () => {
    const p = ai.SYSTEM_PROMPT;
    assert.match(p, /never put 0|Never put 0/i);
    assert.match(p, /ADDED sugar/);
    assert.match(p, /milligrams/);
    assert.match(p, /more reliable than anything you infer visually/);
  });
  test('text user message', () => {
    const m = ai.buildUserMessage({ mode: 'text', query: 'oatmeal' });
    assert.equal(m.role, 'user');
    assert.match(m.content, /oatmeal/);
  });
  test('photo user message: image block + labeled hint only when present', () => {
    const withHint = ai.buildUserMessage({ mode: 'photo', image: 'AAAA', mediaType: 'image/jpeg', hint: 'beef stew, 1½ cups' });
    assert.equal(withHint.content[0].type, 'image');
    assert.equal(withHint.content[0].source.media_type, 'image/jpeg');
    assert.match(withHint.content[1].text, /user's own description/);
    assert.match(withHint.content[1].text, /beef stew, 1½ cups/);
    const without = ai.buildUserMessage({ mode: 'photo', image: 'AAAA', mediaType: 'image/jpeg' });
    assert.doesNotMatch(without.content[1].text, /own description/);
  });
});

describe('dish naming', () => {
  const p = ai.SYSTEM_PROMPT;
  const nameField = ai.REPORT_NUTRITION_TOOL.input_schema.properties.items.items.properties.name.description;
  test('the prompt asks for the dish’s own name, then a plain description', () => {
    assert.match(p, /Naming \(the name field\)/);
    assert.match(p, /"Pad Krapow \(Thai basil chicken with rice\)"/);
    assert.match(nameField, /own name/);
    assert.match(nameField, /Pad Krapow \(Thai basil chicken with rice\)/);
  });
  test('a name the user gave wins; an unsure name is never guessed', () => {
    assert.match(p, /If the user named the dish, theirs is the name to use/);
    assert.match(p, /Never guess a name/);
    assert.match(p, /plain description as the name/);
  });
  test('a real name with accents or its own script survives normalizing', () => {
    const [a, b] = ai.normalizeItems({ items: [
      { name: 'Bánh Mì (Vietnamese pork sandwich)', calories: 570 },
      { name: 'ผัดกะเพรา', calories: 555 },
    ] });
    assert.equal(a.name, 'Bánh Mì (Vietnamese pork sandwich)');
    assert.equal(b.name, 'ผัดกะเพรา');
  });
  test('saved answers: words in another alphabet are part of the key', () => {
    assert.notEqual(ai.cacheKey('ผัดกะเพรา chicken'), ai.cacheKey('chicken'));
    assert.notEqual(ai.cacheKey('ผัดกะเพรา'), ai.cacheKey('비빔밥'));
    assert.equal(ai.cacheKey('Phở'), 'pho');
  });
});

describe('classifyResponse', () => {
  const call = { type: 'tool_use', id: 't1', name: 'report_nutrition', input: { items: [] } };
  test('report_nutrition call → items', () => {
    const r = ai.classifyResponse({ stop_reason: 'tool_use', content: [{ type: 'text', text: 'ok' }, call] });
    assert.equal(r.kind, 'items');
    assert.deepEqual(r.input, { items: [] });
  });
  test('refusal is checked before content (even with a tool call present)', () => {
    const r = ai.classifyResponse({ stop_reason: 'refusal', stop_details: { category: 'general_harms' }, content: [call] });
    assert.deepEqual(r, { kind: 'refusal', category: 'general_harms' });
    assert.equal(ai.classifyResponse({ stop_reason: 'refusal', stop_details: null, content: [] }).category, null);
  });
  test('max_tokens is checked before content (input may be truncated)', () => {
    assert.equal(ai.classifyResponse({ stop_reason: 'max_tokens', content: [call] }).kind, 'max_tokens');
  });
  test('pause_turn → pause', () => {
    const r = ai.classifyResponse({ stop_reason: 'pause_turn', content: [{ type: 'server_tool_use', id: 's', name: 'web_search', input: {} }] });
    assert.equal(r.kind, 'pause');
  });
  test('finished without report_nutrition → no_tool', () => {
    assert.equal(ai.classifyResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Oatmeal is ~150 kcal' }] }).kind, 'no_tool');
    assert.equal(ai.classifyResponse({ stop_reason: 'end_turn', content: [] }).kind, 'no_tool');
    assert.equal(ai.classifyResponse(null).kind, 'no_tool');
  });
  test('retry message asks for the tool call', () => {
    const m = ai.buildRetryMessage();
    assert.equal(m.role, 'user');
    assert.match(m.content, /report_nutrition/);
  });
});

describe('echoableContent (append-only history)', () => {
  test('unchanged when no fallback block', () => {
    const c = [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'server_tool_use', id: 's', name: 'web_search', input: {} }];
    assert.deepEqual(ai.echoableContent(c), c);
  });
  test('after a fallback: drops pre-boundary thinking/tool_use/unpaired server_tool_use and the marker', () => {
    const c = [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: 'partial' },
      { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
      { type: 'server_tool_use', id: 's2', name: 'web_search', input: {} },
      { type: 'web_search_tool_result', tool_use_id: 's2', content: [] },
      { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
      { type: 'thinking', thinking: '', signature: 'y' },
      { type: 'text', text: 'after' },
    ];
    const out = ai.echoableContent(c);
    assert.deepEqual(out.map((b) => b.type), ['text', 'server_tool_use', 'web_search_tool_result', 'thinking', 'text']);
    assert.equal(out[1].id, 's2');
  });
  test('non-array → empty', () => assert.deepEqual(ai.echoableContent(undefined), []));
});

describe('normalizeItems', () => {
  const good = {
    name: 'Mandarin Orange Chicken', brand: "Trader Joe's", servingSize: 1, servingUnit: 'cup',
    calories: 330.4, protein: 17.26, carbs: 41, fat: 10.04, fiber: 2, sodium: 640.6,
    saturatedFat: 1.5, addedSugars: 12, confidence: 'high',
    source: { title: 'Trader Joe\'s', url: 'https://www.traderjoes.com/x' }, note: 'From the label.',
  };

  test('rounds sensibly', () => {
    const [it] = ai.normalizeItems({ items: [good] });
    assert.equal(it.calories, 330);
    assert.equal(it.protein, 17.3);
    assert.equal(it.fat, 10);
    assert.equal(it.sodium, 641);
    assert.equal(it.servingSize, 1);
  });
  test('nulls stay null — never coerced to 0', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, brand: null, fiber: null, sodium: null, saturatedFat: null, addedSugars: null, source: null, note: null }] });
    for (const k of ['brand', 'fiber', 'sodium', 'saturatedFat', 'addedSugars', 'source', 'note']) assert.equal(it[k], null, k);
  });
  test('an explicit 0 stays 0', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, sodium: 0, fiber: 0 }] });
    assert.equal(it.sodium, 0);
    assert.equal(it.fiber, 0);
  });
  test('non-numeric optional fields become null, not 0', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, fiber: 'lots', sodium: NaN, addedSugars: undefined }] });
    assert.equal(it.fiber, null);
    assert.equal(it.sodium, null);
    assert.equal(it.addedSugars, null);
  });
  test('negatives are clamped to 0', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, protein: -5, fiber: -1, sodium: -20, calories: -10 }] });
    assert.equal(it.protein, 0);
    assert.equal(it.fiber, 0);
    assert.equal(it.sodium, 0);
    assert.equal(it.calories, 0);
  });
  test('absurd values are capped', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, calories: 1e9, sodium: 1e9 }] });
    assert.equal(it.calories, 10000);
    assert.equal(it.sodium, 50000);
  });
  test('unknown fields are dropped', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, evil: 'x', __proto__x: 1, cholesterol: 9 }] });
    assert.equal('evil' in it, false);
    assert.equal('cholesterol' in it, false);
    assert.deepEqual(Object.keys(it).sort(), [
      'addedSugars', 'brand', 'calories', 'carbs', 'confidence', 'fat', 'fiber', 'name', 'note',
      'protein', 'saturatedFat', 'servingSize', 'servingUnit', 'sodium', 'source',
    ].sort());
  });
  test('bad confidence → low; bad serving size → 1; missing unit → serving', () => {
    const [it] = ai.normalizeItems({ items: [{ ...good, confidence: 'certain', servingSize: 0, servingUnit: '  ' }] });
    assert.equal(it.confidence, 'low');
    assert.equal(it.servingSize, 1);
    assert.equal(it.servingUnit, 'serving');
  });
  test('source must be an http(s) URL; title falls back to the hostname', () => {
    assert.equal(ai.normalizeItems({ items: [{ ...good, source: { title: 'x', url: 'javascript:alert(1)' } }] })[0].source, null);
    assert.equal(ai.normalizeItems({ items: [{ ...good, source: { title: 'x', url: 'ftp://a.b/c' } }] })[0].source, null);
    assert.deepEqual(ai.normalizeItems({ items: [{ ...good, source: { title: '', url: 'https://www.example.com/p' } }] })[0].source,
      { title: 'example.com', url: 'https://www.example.com/p' });
  });
  test('drops items with no name or no calories; tolerates garbage input', () => {
    assert.equal(ai.normalizeItems({ items: [{ ...good, name: '  ' }, { ...good, calories: null }, null, 'x'] }).length, 0);
    assert.deepEqual(ai.normalizeItems(undefined), []);
    assert.deepEqual(ai.normalizeItems({ items: 'nope' }), []);
  });
  test('caps the number of items', () => {
    assert.equal(ai.normalizeItems({ items: Array(40).fill(good) }).length, 12);
  });
});

describe('quota', () => {
  test('quotaDate uses the Pacific calendar day', () => {
    // 2026-10-27 06:30 UTC is still Oct 26 in Pacific (UTC-7).
    assert.equal(ai.quotaDate(new Date('2026-10-27T06:30:00Z')), '2026-10-26');
    assert.equal(ai.quotaDate(new Date('2026-10-27T07:30:00Z')), '2026-10-27');
  });
  test('first lookup of the day creates a fresh doc', () => {
    const r = ai.reserveQuota(undefined, '2026-10-26');
    assert.equal(r.allowed, true);
    assert.deepEqual(r.doc, { date: '2026-10-26', count: 1, inputTokens: 0, outputTokens: 0, webSearches: 0 });
  });
  test('increments under the cap, denies at the cap, leaves doc unchanged when denied', () => {
    const doc = { date: '2026-10-26', count: 39, inputTokens: 5, outputTokens: 6, webSearches: 7 };
    const ok = ai.reserveQuota(doc, '2026-10-26');
    assert.equal(ok.allowed, true);
    assert.equal(ok.doc.count, 40);
    const no = ai.reserveQuota(ok.doc, '2026-10-26');
    assert.equal(no.allowed, false);
    assert.equal(no.doc.count, 40);
  });
  test('resets when the date changes (tokens too)', () => {
    const r = ai.reserveQuota({ date: '2026-10-25', count: 40, inputTokens: 999, outputTokens: 9, webSearches: 9 }, '2026-10-26');
    assert.equal(r.allowed, true);
    assert.deepEqual(r.doc, { date: '2026-10-26', count: 1, inputTokens: 0, outputTokens: 0, webSearches: 0 });
  });
  test('addQuotaUsage accumulates, and refunds the reservation on failure', () => {
    const base = { date: '2026-10-26', count: 3, inputTokens: 100, outputTokens: 10, webSearches: 1 };
    const a = ai.addQuotaUsage(base, '2026-10-26', { inputTokens: 50, outputTokens: 5, webSearches: 2 });
    assert.deepEqual(a, { date: '2026-10-26', count: 3, inputTokens: 150, outputTokens: 15, webSearches: 3 });
    const b = ai.addQuotaUsage(base, '2026-10-26', { inputTokens: 1, outputTokens: 1, webSearches: 0 }, { refund: true });
    assert.equal(b.count, 2);
    assert.equal(ai.addQuotaUsage({ ...base, count: 0 }, '2026-10-26', {}, { refund: true }).count, 0);
  });
  test('sumUsage reads input/output tokens and server_tool_use.web_search_requests', () => {
    let t = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
    t = ai.sumUsage(t, { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5, server_tool_use: { web_search_requests: 2 } });
    t = ai.sumUsage(t, { input_tokens: 10, output_tokens: 3 });
    t = ai.sumUsage(t, undefined);
    assert.deepEqual(t, { inputTokens: 115, outputTokens: 23, webSearches: 2 });
  });
});

describe('validateInput — cached / fresh / fill', () => {
  test('cached mode takes a query and nothing else', () => {
    assert.deepEqual(ai.validateInput({ mode: 'cached', query: ' pcc tikka ' }), { ok: true, value: { mode: 'cached', query: 'pcc tikka' } });
    assert.equal(ai.validateInput({ mode: 'cached' }).ok, false);
  });
  test('text mode passes fresh only when exactly true', () => {
    assert.equal(ai.validateInput({ mode: 'text', query: 'big mac', fresh: true }).value.fresh, true);
    assert.equal(ai.validateInput({ mode: 'text', query: 'big mac', fresh: 'yes' }).value.fresh, undefined);
  });
  test('fill keeps known values, drops the missing ones and junk', () => {
    const r = ai.validateInput({
      mode: 'fill',
      food: { name: '  Kirkland  rotisserie chicken ', brand: 'Kirkland', servingSize: 3, servingUnit: 'oz', calories: 140, protein: 19, sodium: 999, fiber: -2, evil: 'x' },
      missing: ['sodium', 'fiber'],
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.value, {
      mode: 'fill',
      food: { name: 'Kirkland rotisserie chicken', brand: 'Kirkland', servingSize: 3, servingUnit: 'oz', calories: 140, protein: 19 },
      missing: ['sodium', 'fiber'],
    });
  });
  test('fill rejects unknown or empty missing lists and nameless foods', () => {
    assert.equal(ai.validateInput({ mode: 'fill', food: { name: 'egg' }, missing: [] }).ok, false);
    assert.equal(ai.validateInput({ mode: 'fill', food: { name: 'egg' }, missing: ['calories'] }).ok, false);
    assert.equal(ai.validateInput({ mode: 'fill', food: { name: 'egg' }, missing: ['sodium', 'protein'] }).ok, false);
    assert.equal(ai.validateInput({ mode: 'fill', food: {}, missing: ['sodium'] }).ok, false);
  });
  test('fill prompt names the food, serving, known values and only the missing fields', () => {
    const v = ai.validateInput({ mode: 'fill', food: { name: 'Egg', servingSize: 1, servingUnit: 'large', calories: 72 }, missing: ['sodium'] }).value;
    const msg = ai.buildUserMessage(v).content;
    assert.match(msg, /Food: "Egg"/);
    assert.match(msg, /Serving: 1 large/);
    assert.match(msg, /calories 72/);
    assert.match(msg, /Missing: sodium \(mg\)$/m);
  });
});

describe('pickFillValues', () => {
  const food = { name: 'Chili', calories: 300 };
  test('takes only the missing fields, unknown stays null', () => {
    const r = ai.pickFillValues([{ calories: 290, sodium: 812.4, fiber: null, protein: 99, confidence: 'medium', source: null }], food, ['sodium', 'fiber']);
    assert.deepEqual(r.values, { sodium: 812, fiber: null });
    assert.equal(r.confidence, 'medium');
  });
  test('scales to the food’s serving when the AI reported a different portion', () => {
    const r = ai.pickFillValues([{ calories: 600, sodium: 1000, fiber: 8 }], food, ['sodium', 'fiber']);
    assert.deepEqual(r.values, { sodium: 500, fiber: 4 });
  });
  test('no item → all null, low confidence', () => {
    assert.deepEqual(ai.pickFillValues([], food, ['sodium']), { values: { sodium: null }, confidence: 'low', source: null });
  });
});

describe('answer cache helpers', () => {
  test('cacheKey normalizes case, accents, apostrophes and punctuation', () => {
    assert.equal(ai.cacheKey("  Trader Joe's  Crème-Brûlée!! "), 'trader joes creme brulee');
    assert.equal(ai.cacheKey('PCC Tikka Bowl'), ai.cacheKey('pcc   tikka-bowl'));
  });
  test('fillCacheKey separates foods, servings and field sets', () => {
    const a = ai.fillCacheKey({ name: 'Egg', servingSize: 1, servingUnit: 'large' }, ['sodium']);
    assert.notEqual(a, ai.fillCacheKey({ name: 'Egg', servingSize: 2, servingUnit: 'large' }, ['sodium']));
    assert.notEqual(a, ai.fillCacheKey({ name: 'Egg', servingSize: 1, servingUnit: 'large' }, ['sodium', 'fiber']));
  });
  test('isCacheFresh honours the TTL', () => {
    const now = Date.parse('2026-12-07T00:00:00Z');
    assert.equal(ai.isCacheFresh({ createdAt: '2026-12-01T00:00:00Z' }, now), true);
    assert.equal(ai.isCacheFresh({ createdAt: '2026-01-01T00:00:00Z' }, now), false);
    assert.equal(ai.isCacheFresh(null, now), false);
  });
  test('buildCacheDoc stores the query and name keys for prefix search', () => {
    const d = ai.buildCacheDoc('PCC tikka bowl', [{ name: 'Chicken Tikka Bowl', calories: 540 }], 'm', new Date('2026-12-07T00:00:00Z'));
    assert.equal(d.q, 'pcc tikka bowl');
    assert.equal(d.nameKey, 'chicken tikka bowl');
    assert.equal(d.createdAt, '2026-12-07T00:00:00.000Z');
  });
  test('mergeCacheHits drops stale/empty docs, dedupes by name, caps the list', () => {
    const now = Date.parse('2026-12-07T00:00:00Z');
    const fresh = '2026-12-01T00:00:00Z';
    const docs = [
      { q: 'pcc tikka', query: 'pcc tikka', items: [{ name: 'Tikka Bowl' }], createdAt: fresh },
      { q: 'tikka bowl', query: 'tikka bowl', items: [{ name: 'tikka bowl' }], createdAt: fresh },
      { q: 'old', items: [{ name: 'Old' }], createdAt: '2025-01-01T00:00:00Z' },
      { q: 'empty', items: [], createdAt: fresh },
      { q: 'a', query: 'a', items: [{ name: 'A' }], createdAt: fresh },
      { q: 'b', query: 'b', items: [{ name: 'B' }], createdAt: fresh },
      { q: 'c', query: 'c', items: [{ name: 'C' }], createdAt: fresh },
    ];
    const out = ai.mergeCacheHits(docs, now);
    assert.deepEqual(out.map(a => a.query), ['pcc tikka', 'a', 'b']);
    assert.equal(out[0].cachedAt, fresh);
  });
});
