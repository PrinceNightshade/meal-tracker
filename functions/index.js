// functions/index.js — Cloud Functions for meal-tracker.
//
// aiFoodLookup: the AI food lookup (see below). The old syncWellness endpoint
// (Apple Health → Shortcut → Firestore) was removed Dec 2026: wellness is
// shelved, and its shared-secret auth let any holder write any user's data —
// not safe once the app has public users. Recover it from git history.

const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const Anthropic = require('@anthropic-ai/sdk');
const ai = require('./lib/ai-lookup');

initializeApp();
const db = getFirestore();

const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');

// ── aiFoodLookup ────────────────────────────────────────────────────────────
//
// POST { mode:'text', query, fresh? } | { mode:'photo', image:<base64>, mediaType, hint? }
//      | { mode:'cached', query }   → { answers:[{query, items, cachedAt}] }  (free, no AI call)
//      | { mode:'fill', food, missing:[...] } → { values, confidence, source, cached }
// Authorization: Bearer <Firebase ID token>
//   → { items:[...], model, cached, cachedAt }
//
// Shared answer cache: every successful text lookup is saved in aiCache/{key} (and
// fill answers in aiFillCache/{key}), shared across accounts and holding only food
// names + nutrients (never who asked). The same words again come back instantly and
// don't count against the quota; `fresh` skips the read and overwrites the answer.
// Photos are never cached. Only this function touches these collections (Admin SDK),
// so the per-user Firestore security rules are unchanged.
//
// Calls Claude (Sonnet 5.5) with the web search server tool; the answer arrives
// as a strict `report_nutrition` tool call that we only read, never execute.
// Per-user daily cap (aiQuota/{uid}) keeps cost bounded. Pure logic
// lives in lib/ai-lookup.js (unit-tested); this file is the I/O around it.

const LOOKUP_DEADLINE_MS = 100 * 1000; // stay under the 120s function timeout

// The quota lives in a top-level collection, NOT under users/{uid}: the
// Firestore rules let a user write anything under their own users/{uid}, so a
// quota stored there could be reset from the browser. No rule matches a
// top-level collection, so only this function (Admin SDK) can touch it.
const quotaRef = (uid) => db.collection('aiQuota').doc(uid);

async function reserveLookup(uid, today) {
  const ref = quotaRef(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const { allowed, doc } = ai.reserveQuota(snap.exists ? snap.data() : undefined, today);
    if (allowed) tx.set(ref, doc);
    return allowed;
  });
}

async function recordUsage(uid, today, usage, refund) {
  const ref = quotaRef(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    tx.set(ref, ai.addQuotaUsage(snap.exists ? snap.data() : undefined, today, usage, { refund }));
  });
}

const CACHE = 'aiCache';
const FILL_CACHE = 'aiFillCache';

async function readCache(collection, key) {
  try {
    const snap = await db.collection(collection).doc(ai.cacheDocId(key)).get();
    const d = snap.exists ? snap.data() : null;
    if (!ai.isCacheFresh(d)) return null;
    snap.ref.update({ hits: FieldValue.increment(1), lastHitAt: new Date().toISOString() }).catch(() => {});
    return d;
  } catch (e) {
    console.error('aiFoodLookup cache read failed', e && e.message);
    return null;
  }
}

async function writeCache(collection, key, doc) {
  try {
    await db.collection(collection).doc(ai.cacheDocId(key)).set(doc);
  } catch (e) {
    console.error('aiFoodLookup cache write failed', e && e.message);
  }
}

/** Prefix search over saved answers, by typed words and by food name. */
async function searchCache(query) {
  const k = ai.cacheKey(query);
  if (k.length < ai.MIN_CACHE_QUERY) return [];
  const prefix = (field) => db.collection(CACHE)
    .where(field, '>=', k).where(field, '<', k + '\uf8ff')
    .limit(ai.CACHE_SEARCH_LIMIT * 2).get()
    .then((snap) => snap.docs.map((d) => d.data()))
    .catch((e) => { console.error('aiFoodLookup cache search failed', e && e.message); return []; });
  const [byQuery, byName] = await Promise.all([prefix('q'), prefix('nameKey')]);
  return ai.mergeCacheHits([...byQuery, ...byName]);
}

/** Run the lookup loop. Returns { items } or { error, status, message }. */
async function runLookup(client, input, usageOut) {
  const startedAt = Date.now();
  const messages = [ai.buildUserMessage(input)];
  let continuations = 0;
  let retriedForTool = false;

  for (;;) {
    if (Date.now() - startedAt > LOOKUP_DEADLINE_MS) {
      return { status: 502, message: 'The lookup took too long. Please try again.' };
    }
    const response = await client.beta.messages.create(ai.buildRequestParams(messages));
    const u = ai.sumUsage(usageOut, response.usage);
    usageOut.inputTokens = u.inputTokens; usageOut.outputTokens = u.outputTokens; usageOut.webSearches = u.webSearches;

    const result = ai.classifyResponse(response);
    if (result.kind === 'items') {
      return { items: ai.normalizeItems(result.input), model: response.model };
    }
    if (result.kind === 'refusal') {
      console.error('aiFoodLookup refusal', result.category);
      return { status: 422, message: "The AI couldn't help with that one. Try rewording it, or add it manually." };
    }
    if (result.kind === 'max_tokens') {
      console.error('aiFoodLookup max_tokens');
      return { status: 502, message: 'The answer was too long to finish. Try a simpler description.' };
    }
    if (result.kind === 'pause') {
      // Server-tool loop hit its iteration limit: re-send with the assistant turn appended.
      if (++continuations > ai.MAX_CONTINUATIONS) {
        return { status: 502, message: 'The lookup took too long. Please try again.' };
      }
      messages.push({ role: 'assistant', content: ai.echoableContent(response.content) });
      continue;
    }
    // no_tool: finished without calling report_nutrition. Ask once.
    if (retriedForTool) {
      console.error('aiFoodLookup: no report_nutrition call after retry');
      return { status: 502, message: "The AI didn't return a result. Please try again." };
    }
    retriedForTool = true;
    const echoed = ai.echoableContent(response.content);
    if (echoed.length) messages.push({ role: 'assistant', content: echoed });
    messages.push(ai.buildRetryMessage());
  }
}

exports.aiFoodLookup = onRequest(
  {
    region: 'us-central1',
    secrets: [ANTHROPIC_API_KEY],
    cors: ['https://princenightshade.github.io', 'http://localhost:3000'],
    timeoutSeconds: 120,
    memory: '512MiB',
    maxInstances: 3,
  },
  async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

    // 1) Auth — Firebase ID token.
    const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!m) return res.status(401).json({ error: 'unauthorized', message: 'Sign in to use AI lookup.' });
    let uid;
    try {
      uid = (await getAuth().verifyIdToken(m[1])).uid;
    } catch (e) {
      return res.status(401).json({ error: 'unauthorized', message: 'Sign in to use AI lookup.' });
    }

    // 2) Input.
    const v = ai.validateInput(req.body);
    if (!v.ok) return res.status(400).json({ error: 'bad_request', message: v.error });
    const input = v.value;

    // 2b) Shared cache — saved answers are free and skip the quota.
    if (input.mode === 'cached') {
      return res.json({ answers: await searchCache(input.query) });
    }
    let cacheKey = null;
    let cacheCollection = null;
    if (input.mode === 'text') {
      cacheKey = ai.cacheKey(input.query);
      cacheCollection = CACHE;
    } else if (input.mode === 'fill') {
      cacheKey = ai.fillCacheKey(input.food, input.missing);
      cacheCollection = FILL_CACHE;
    }
    if (cacheKey && cacheKey.length >= 2 && !input.fresh) {
      const hit = await readCache(cacheCollection, cacheKey);
      if (hit && input.mode === 'text' && Array.isArray(hit.items) && hit.items.length) {
        return res.json({ items: hit.items, model: hit.model || null, cached: true, cachedAt: hit.createdAt });
      }
      if (hit && input.mode === 'fill' && hit.values) {
        return res.json({ values: hit.values, confidence: hit.confidence, source: hit.source || null, cached: true });
      }
    }

    // 3) Quota — reserve one lookup (refunded if the model call fails).
    const today = ai.quotaDate();
    try {
      if (!(await reserveLookup(uid, today))) {
        return res.status(429).json({
          error: 'quota',
          message: `You've used today's ${ai.DAILY_CAP} AI lookups. They reset at midnight Pacific.`,
        });
      }
    } catch (e) {
      console.error('aiFoodLookup quota error', e);
      return res.status(500).json({ error: 'quota_failed', message: 'Something went wrong. Please try again.' });
    }

    // 4) Ask Claude.
    const usage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
    let outcome;
    try {
      const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY.value(), maxRetries: 1, timeout: 60 * 1000 });
      outcome = await runLookup(client, input, usage);
    } catch (e) {
      // Log details server-side only; never return raw errors.
      console.error('aiFoodLookup model error', e && e.status, e && e.message);
      outcome = { status: 502, message: 'The AI lookup failed. Please try again.' };
    }

    const failed = !outcome.items;
    try {
      await recordUsage(uid, today, usage, failed);
    } catch (e) {
      console.error('aiFoodLookup usage write failed', e);
    }

    if (failed) return res.status(outcome.status).json({ error: 'lookup_failed', message: outcome.message });

    if (input.mode === 'fill') {
      const fill = ai.pickFillValues(outcome.items, input.food, input.missing);
      if (input.missing.some((k) => fill.values[k] != null)) {
        await writeCache(FILL_CACHE, cacheKey, { ...fill, createdAt: new Date().toISOString(), hits: 0 });
      }
      return res.json({ ...fill, cached: false });
    }
    if (input.mode === 'text' && outcome.items.length && cacheKey && cacheKey.length >= 2) {
      await writeCache(CACHE, cacheKey, ai.buildCacheDoc(input.query, outcome.items, outcome.model));
    }
    return res.json({ items: outcome.items, model: outcome.model, cached: false });
  }
);
