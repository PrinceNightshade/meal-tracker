// ai-lookup.js — "Look it up with AI": client for the aiFoodLookup Cloud Function.
//
// lookupFoodText(query) / lookupFoodPhoto(file, { hint }) POST to the function with
// the signed-in user's Firebase ID token and resolve to an array of review items
// (never auto-added — the review sheet in app.js is mandatory). Failures reject with
// an AiLookupError whose `.message` is already friendly and safe to show.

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
    if (!data || !Array.isArray(data.items)) throw new AiLookupError('failed', MESSAGES.failed, 'malformed response');
    return data.items;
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
    const items = toReviewItems(await post(await makeBody(), signal));
    count = items.length;
    if (!count) outcome = 'empty';
    return items;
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

/** Text lookup → review items ([] when nothing reliable was found). */
export function lookupFoodText(query, { signal } = {}) {
  return run('text', false, () => ({ mode: 'text', query: String(query).trim() }), signal);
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
