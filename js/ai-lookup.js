// ai-lookup.js — "Look it up with AI": client for the aiFoodLookup Cloud Function.
//
// lookupFoodText(query) / lookupFoodPhoto(file, { hint }) POST to the function with
// the signed-in user's Firebase ID token and resolve to { items, cached, cachedAt }
// (never auto-added — the review sheet in app.js is mandatory). Failures reject with
// an AiLookupError whose `.message` is already friendly and safe to show.
//
// Shared answer cache (server-side, aiCache collection): a text lookup someone already
// ran comes back instantly and free; findCachedAnswers(query) surfaces those saved
// answers in search as you type. fillMissingNutrients(food, missing) asks for only the
// unknown fields (sodium, fiber, …) of a database food.

import { getIdToken } from './firebase.js';
import { logError } from './errorlog.js';
import * as usage from './usage.js';

export const AI_ENDPOINT = 'https://us-central1-meal-tracker-f3bea.cloudfunctions.net/aiFoodLookup';
export const MAX_HINT = 200;
const PHOTO_MAX_DIM = 1280;
const PHOTO_QUALITY = 0.85;
const REQUEST_TIMEOUT_MS = 110 * 1000;

// code: signed-out | quota | offline | refused | bad-image | cancelled | failed
export class AiLookupError extends Error {
  // `detail` is a short technical note for the error log (never shown to the user).
  constructor(code, message, detail) {
    super(message);
    this.name = 'AiLookupError';
    this.code = code;
    this.detail = detail || null;
  }
}

const MESSAGES = {
  'signed-out': 'Sign in to use AI lookup.',
  offline: "You're offline — AI lookup needs a connection.",
  failed: "AI lookup didn't work this time. Try again, or add it manually.",
  'bad-image': "Couldn't read that photo. Try a different one.",
  refused: "The AI couldn't help with that one. Try rewording it, or add it manually.",
  quota: "You've reached today's AI lookup limit. It resets at midnight Pacific.",
};

// ── Photo prep ──

// Downscale to ~1280px on the long edge and re-encode as JPEG, returning raw base64
// (no data: prefix). Keeps uploads small and fast on cellular.
export function resizeImageToBase64(file, maxDim = PHOTO_MAX_DIM, quality = PHOTO_QUALITY) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality).split(',')[1]);
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image decode failed')); };
    img.src = url;
  });
}

// ── Request ──

async function post(body, signal) {
  const token = await getIdToken().catch(() => null);
  if (!token) throw new AiLookupError('signed-out', MESSAGES['signed-out']);

  // One AbortController covers the caller's Cancel and our own timeout.
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) throw new AiLookupError('cancelled', 'Cancelled');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  let res;
  try {
    res = await fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (signal && signal.aborted) throw new AiLookupError('cancelled', 'Cancelled');
    if (e && e.name === 'AbortError') throw new AiLookupError('failed', MESSAGES.failed, 'request timed out');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new AiLookupError('offline', MESSAGES.offline);
    throw new AiLookupError('failed', MESSAGES.failed, 'network error');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }

  if (res.ok) {
    if (!data || typeof data !== 'object') throw new AiLookupError('failed', MESSAGES.failed, 'malformed response');
    return data;
  }
  const serverMsg = data && typeof data.message === 'string' ? data.message : null;
  if (res.status === 401) throw new AiLookupError('signed-out', MESSAGES['signed-out']);
  if (res.status === 429) throw new AiLookupError('quota', serverMsg || MESSAGES.quota);
  if (res.status === 422) throw new AiLookupError('refused', serverMsg || MESSAGES.refused);
  throw new AiLookupError('failed', MESSAGES.failed, `HTTP ${res.status}`);
}

// Review-sheet items: the server already clamps/rounds; just make sure the shapes
// are what the sheet expects (null stays null — never coerced to 0).
function toReviewItems(items) {
  return items.filter((it) => it && typeof it.name === 'string' && it.name).map((it) => ({
    name: it.name,
    brand: it.brand || null,
    servingSize: Number(it.servingSize) > 0 ? Number(it.servingSize) : 1,
    servingUnit: it.servingUnit || 'serving',
    calories: Number(it.calories) || 0,
    protein: Number(it.protein) || 0,
    carbs: Number(it.carbs) || 0,
    fat: Number(it.fat) || 0,
    fiber: it.fiber == null ? null : Number(it.fiber),
    sodium: it.sodium == null ? null : Number(it.sodium),
    saturatedFat: it.saturatedFat == null ? null : Number(it.saturatedFat),
    addedSugars: it.addedSugars == null ? null : Number(it.addedSugars),
    confidence: ['high', 'medium', 'low'].includes(it.confidence) ? it.confidence : 'low',
    source: it.source && /^https?:\/\//i.test(it.source.url || '') ? { title: it.source.title || it.source.url, url: it.source.url } : null,
    note: it.note || null,
  }));
}

async function run(mode, hasNote, makeBody, signal) {
  const started = Date.now();
  let outcome = 'ok';
  let count = 0;
  try {
    const data = await post(await makeBody(), signal);
    if (!Array.isArray(data.items)) throw new AiLookupError('failed', MESSAGES.failed, 'malformed response');
    const items = toReviewItems(data.items);
    count = items.length;
    if (!count) outcome = 'empty';
    else if (data.cached) outcome = 'cached';
    return { items, cached: !!data.cached, cachedAt: data.cachedAt || null };
  } catch (e) {
    if (e instanceof AiLookupError) {
      outcome = e.code === 'signed-out' ? 'signed_out' : e.code;
      // Only genuine faults go to the error log — signed-out / quota / offline /
      // refused / cancelled are normal states, not bugs. (Constant context, no user data.)
      if (e.code === 'failed') logError('ai-lookup', new Error(`ai-lookup: ${e.detail || 'failed'}`));
    } else {
      outcome = 'failed';
      logError('ai-lookup', e);
    }
    throw e;
  } finally {
    usage.track('ai_lookup', { mode, outcome, ms: Date.now() - started, items: count, hasNote });
  }
}

/**
 * Text lookup → { items, cached, cachedAt } (items [] when nothing reliable was found).
 * A saved answer for the same words comes back instantly unless `fresh` is set.
 */
export function lookupFoodText(query, { signal, fresh = false } = {}) {
  return run('text', false, () => {
    const body = { mode: 'text', query: String(query).trim() };
    if (fresh) body.fresh = true;
    return body;
  }, signal);
}

/**
 * Saved AI answers whose words start with what's typed — for search, as you type.
 * Free (no AI call, no quota) and silent: any failure (signed out, offline, an older
 * deployed function) just means no saved answers. Resolves to
 * [{ query, items, cachedAt }], items already shaped like review items.
 */
export async function findCachedAnswers(query, { signal } = {}) {
  const q = String(query || '').trim();
  if (q.length < 3) return [];
  try {
    const data = await post({ mode: 'cached', query: q }, signal);
    const answers = Array.isArray(data.answers) ? data.answers : [];
    return answers.map((a) => {
      const items = toReviewItems(Array.isArray(a && a.items) ? a.items : []);
      return items.length && typeof a.query === 'string' ? { query: a.query, items, cachedAt: a.cachedAt || null } : null;
    }).filter(Boolean);
  } catch (e) {
    return [];
  }
}

export const FILLABLE = ['sodium', 'fiber', 'saturatedFat', 'addedSugars']; // sodium first: Eric's #1 BP lever

/** The fillable nutrients this food doesn't know (null/undefined — never a real 0). */
export function missingNutrients(food) {
  if (!food) return [];
  return FILLABLE.filter((k) => food[k] == null);
}

/**
 * Ask AI for just the missing nutrients of a database food, for the food's own serving.
 * Resolves to { values: {sodium: 480, fiber: null, …}, confidence, source, cached };
 * a value the AI couldn't find stays null. Rejects with AiLookupError like the others.
 */
export async function fillMissingNutrients(food, missing, { signal } = {}) {
  const started = Date.now();
  let outcome = 'ok';
  try {
    const f = {};
    for (const k of ['name', 'brand', 'servingUnit']) if (typeof food[k] === 'string' && food[k]) f[k] = food[k];
    for (const k of ['servingSize', 'calories', 'protein', 'carbs', 'fat', ...FILLABLE]) {
      if (typeof food[k] === 'number' && Number.isFinite(food[k])) f[k] = food[k];
    }
    const data = await post({ mode: 'fill', food: f, missing }, signal);
    const values = {};
    for (const k of missing) {
      const v = data.values && data.values[k];
      values[k] = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
    }
    if (missing.every((k) => values[k] == null)) outcome = 'empty';
    else if (data.cached) outcome = 'cached';
    return {
      values,
      confidence: ['high', 'medium', 'low'].includes(data.confidence) ? data.confidence : 'low',
      source: data.source && /^https?:\/\//i.test(data.source.url || '') ? { title: data.source.title || data.source.url, url: data.source.url } : null,
      cached: !!data.cached,
    };
  } catch (e) {
    if (e instanceof AiLookupError) {
      outcome = e.code === 'signed-out' ? 'signed_out' : e.code;
      if (e.code === 'failed') logError('ai-fill', new Error(`ai-fill: ${e.detail || 'failed'}`));
    } else {
      outcome = 'failed';
      logError('ai-fill', e);
    }
    throw e;
  } finally {
    usage.track('ai_fill', { outcome, ms: Date.now() - started, fields: missing.length });
  }
}

/** Photo lookup (+ optional note typed by the user) → review items. */
export function lookupFoodPhoto(file, { hint = '', signal } = {}) {
  const note = String(hint || '').trim().slice(0, MAX_HINT);
  return run('photo', !!note, async () => {
    let image;
    try {
      image = await resizeImageToBase64(file);
    } catch (e) {
      throw new AiLookupError('bad-image', MESSAGES['bad-image']);
    }
    const body = { mode: 'photo', image, mediaType: 'image/jpeg' };
    if (note) body.hint = note;
    return body;
  }, signal);
}
