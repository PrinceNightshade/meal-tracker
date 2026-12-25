// store.js — localStorage data layer
import { shiftDate, todayStr } from './ui.js';
import { getCommonFood } from './api.js';
import { matchKey } from './text-key.js';

const KEYS = {
  days: 'mt_days',
  goals: 'mt_goals',
  favorites: 'mt_favorites',
  myFoods: 'mt_myfoods',
  weight: 'mt_weight',
  profile: 'mt_profile',
  hiddenRecents: 'mt_hidden_recents',
  dirty: 'mt_dirty',
  glucose: 'mt_glucose',
};

// ── Whose data is on this device ──

const OWNER_KEY = 'mt_owner';
const DEVICE_PREFS = ['mt_theme', 'mt_accent']; // look and feel only, nothing personal

// Erase everything the app stored on this device except the theme choice.
export function wipeLocalData() {
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    .filter(k => k.startsWith('mt_') && !DEVICE_PREFS.includes(k))
    .forEach(k => localStorage.removeItem(k));
}

// Call at sign-in, before pulling. When a DIFFERENT account last used this
// device its data is erased first, so one person never sees another's log or
// syncs it into their own account. Returns true if anything was erased. Data
// logged before anyone signed in has no owner and is kept, as before.
export function claimLocalData(uid) {
  const owner = localStorage.getItem(OWNER_KEY);
  const switched = !!owner && owner !== uid;
  if (switched) wipeLocalData();
  localStorage.setItem(OWNER_KEY, uid);
  return switched;
}

export const DEFAULT_GOALS = {
  calories: 2000,
  protein: 150,
  carbs: 200,
  fat: 65,
  addedSugars: 25,
  sodiumGoal: 2300,
  fiberGoal: 30,
  satFatGoal: 20, // grams — a "keep under" limit (~<10% of 2000 kcal); context, not a budget
  weightGoal: null,
  // Nursing mode (account-level, syncs with goals). `calories` is then read as a
  // FLOOR to reach, not a ceiling. waterGoal (cups) / caffeineGoal (mg) are only
  // surfaced in nursing mode.
  nursing: false,
  waterGoal: 12,
  caffeineGoal: 300,
  // GDM mode (gestational diabetes; account-level, syncs with goals). Mutually
  // exclusive with nursing. Targets are her care team's — defaults are common
  // starting points, all editable. Per-meal carb budgets show on meal cards.
  gdm: false,
  glucoseFasting: 95,     // mg/dL, fasting target (in range = strictly under)
  glucosePostMeal: 140,   // mg/dL, after-meal target (140 pairs with a 1-hour test)
  postMealWindow: 1,      // hours after eating she tests: 1 or 2
  // Grams per meal, 0 = not set. No default on purpose: the app never invents a
  // carb limit in pregnancy, she enters her care team's numbers.
  carbsBreakfast: 0,
  carbsLunch: 0,
  carbsDinner: 0,
  carbsSnack: 0,          // all of the day's snacks together
  usageEnabled: false, // opt-in "Record how I use the app" (see usage.js) — account-level, syncs with goals
};

// Nursing-mode starting points. General guidance figures, all editable — the
// calorie field tells the user to overwrite it with their provider's number.
export const NURSING_EXTRA_KCAL = 400;   // added to maintenance (TDEE)
export const NURSING_DEFAULT_PROTEIN = 90;

// GDM: the untouched 150 g protein goal is a weight-loss number. Published pregnancy
// figures run from a 71 g minimum to 80-100 g. Carbs: pregnancy guidance (DRI) sets a
// 175 g/day MINIMUM, so a suggested goal never goes under it.
export const GDM_DEFAULT_PROTEIN = 90;
export const PREGNANCY_MIN_CARBS = 175;

// Foods that very likely contain caffeine. Used ONLY to mark a caffeine total as
// incomplete when one of these is logged without a known value (never to guess
// an amount). Everything else with no caffeine value is treated as having none.
const LIKELY_CAFFEINE = /coffee|espresso|latte|cappuccino|americano|macchiato|mocha|cold brew|frappuccino|\btea\b|matcha|chai|\bcola\b|\bcoke\b|pepsi|mountain dew|dr\.? ?pepper|energy drink|red bull|monster energy|celsius|yerba|pre-?workout/i;
const NOT_CAFFEINE = /decaf|herbal|caffeine[- ]free|rooibos|chamomile|peppermint|sprite|golden milk/i;
export function likelyHasCaffeine(name) {
  const n = String(name || '');
  return LIKELY_CAFFEINE.test(n) && !NOT_CAFFEINE.test(n);
}

function read(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// A failed write means the change the user just made was NOT saved. app.js
// registers a handler so that's surfaced (toast + error log), never silent.
let storageErrorHandler = null;
export function setStorageErrorHandler(fn) {
  storageErrorHandler = fn;
}

function writeRaw(key, raw) {
  try {
    localStorage.setItem(key, raw);
    return true;
  } catch (e) {
    console.warn(e.name === 'QuotaExceededError' ? 'localStorage quota exceeded' : 'localStorage write failed:', e);
    try { storageErrorHandler?.(e); } catch { /* never let reporting break a write path */ }
    return false;
  }
}

function write(key, data) {
  return writeRaw(key, JSON.stringify(data));
}

// ── Unsynced-change tracking ──
// A key ('day:2026-11-11', 'weight', 'goals', …) is marked dirty when a local
// change is handed to the cloud push, and cleared only when the server confirms
// that exact push. If the app is closed first (offline, iOS suspending the PWA),
// the mark survives: the next pull keeps the local copy and re-pushes it instead
// of overwriting it with the older cloud one.

export function getDirty() {
  return read(KEYS.dirty) || {};
}

export function isDirty(key) {
  return Object.prototype.hasOwnProperty.call(getDirty(), key);
}

// Returns a token; pass it to clearDirty so an older push finishing late can't
// clear the mark of a newer, still-unconfirmed change.
export function markDirty(key) {
  const dirty = getDirty();
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  dirty[key] = token;
  write(KEYS.dirty, dirty);
  return token;
}

// With a token: clears only if it still matches. Without: clears unconditionally.
export function clearDirty(key, token) {
  const dirty = getDirty();
  if (!Object.prototype.hasOwnProperty.call(dirty, key)) return;
  if (token !== undefined && dirty[key] !== token) return;
  delete dirty[key];
  write(KEYS.dirty, dirty);
}

// ── Profile ──

export function getProfile() {
  return read(KEYS.profile) || { sex: null, birthYear: null, heightFt: null, heightIn: null, activityLevel: 'sedentary' };
}

export function getAge() {
  const profile = getProfile();
  if (!profile.birthYear) return null;
  return new Date().getFullYear() - profile.birthYear;
}

export function isUnderage() {
  const age = getAge();
  return age !== null && age < 20;
}

export function saveProfile(profile) {
  write(KEYS.profile, profile);
}

// Mifflin-St Jeor BMR + activity multiplier → TDEE
export function estimateTDEE() {
  const profile = getProfile();
  const history = getWeightHistory(0);
  const age = getAge();
  if (!profile.sex || !age || !profile.heightFt || history.length === 0) return null;
  if (isUnderage()) return null;

  const weightKg = history[history.length - 1].weight * 0.453592;
  const heightCm = (profile.heightFt * 12 + (profile.heightIn || 0)) * 2.54;

  let bmr;
  if (profile.sex === 'male') {
    bmr = 10 * weightKg + 6.25 * heightCm - 5 * age + 5;
  } else {
    bmr = 10 * weightKg + 6.25 * heightCm - 5 * age - 161;
  }

  const multipliers = {
    sedentary: 1.2,
    light: 1.375,
    moderate: 1.55,
    active: 1.725,
    very_active: 1.9,
  };

  const tdee = Math.round(bmr * (multipliers[profile.activityLevel] || 1.2));
  return { bmr: Math.round(bmr), tdee, activityLevel: profile.activityLevel };
}

// Suggested macros based on TDEE, adjusted for weight goal
// Safe limits: max ~1 lb/week loss (500 cal deficit), max ~0.5 lb/week gain (250 cal surplus)
// Never goes below BMR
export function getSuggestedGoals() {
  const est = estimateTDEE();
  if (!est) return null;

  const { tdee, bmr } = est;
  const goals = getGoals();
  const history = getWeightHistory(0);

  let targetCals = tdee;
  let description = 'maintenance';

  if (goals.nursing) {
    // Nursing: never a deficit, whatever weight goal is stored. Protein stays
    // whatever the user has set; fat ~30%; carbs take the remainder.
    targetCals = tdee + NURSING_EXTRA_KCAL;
    const protein = goals.protein > 0 ? goals.protein : NURSING_DEFAULT_PROTEIN;
    const fat = Math.round((targetCals * 0.3) / 9);
    return {
      calories: targetCals,
      protein,
      carbs: Math.max(0, Math.round((targetCals - protein * 4 - fat * 9) / 4)),
      fat,
      tdee,
      bmr,
      targetCals,
      description: `maintenance + ${NURSING_EXTRA_KCAL} for nursing`,
    };
  }

  // GDM: never a deficit during pregnancy, whatever weight goal is stored.
  if (goals.weightGoal && history.length > 0 && !goals.gdm) {
    const currentWeight = history[history.length - 1].weight;
    const diff = goals.weightGoal - currentWeight;

    if (Math.abs(diff) > 1) { // more than 1 lb from goal
      if (diff < 0) {
        // Losing weight — target 1 lb/week (500 cal/day deficit), cap at 2 lb/week (1000)
        // Scale deficit by how much there is to lose: gentler when close
        const lbsToLose = Math.abs(diff);
        const weeklyRate = Math.min(lbsToLose > 20 ? 1.5 : 1, 2); // slightly more aggressive if far out
        const deficit = Math.round(weeklyRate * 500);
        targetCals = Math.max(tdee - deficit, bmr); // never below BMR
        const actualRate = +((tdee - targetCals) / 500).toFixed(1);
        description = `${deficit} cal deficit (~${actualRate} lb/wk loss)`;
      } else {
        // Gaining weight — target 0.5 lb/week (250 cal/day surplus)
        const surplus = 250;
        targetCals = tdee + surplus;
        description = `${surplus} cal surplus (~0.5 lb/wk gain)`;
      }
    }
  }

  return {
    calories: targetCals,
    // ~30% protein, ~40% carbs, ~30% fat
    protein: Math.round((targetCals * 0.3) / 4),
    carbs: Math.max(goals.gdm ? PREGNANCY_MIN_CARBS : 0, Math.round((targetCals * 0.4) / 4)),
    fat: Math.round((targetCals * 0.3) / 9),
    tdee,
    bmr,
    targetCals,
    description,
  };
}

// ── Goals ──

export function getGoals() {
  return read(KEYS.goals) || { ...DEFAULT_GOALS };
}

// The goals after switching to `mode` ('standard' | 'gdm' | 'nursing'). `est` is
// estimateTDEE() or null. Each mode stashes the numbers it replaces and leaving
// it puts them back. Pure, so the "no deficit while pregnant or nursing" rule is
// tested (tests/nursing.test.js, tests/glucose.test.js).
export function goalsForMode(current, mode, est) {
  let next = { ...current };
  if (next.nursing) {
    const { preNursing, ...rest } = next;
    next = { ...rest, nursing: false, ...(preNursing || {}) };
  }
  if (next.gdm) {
    const { preGdm, ...rest } = next;
    next = { ...rest, gdm: false, ...(preGdm || {}) };
  }
  if (mode === 'nursing') {
    next = {
      ...next,
      nursing: true,
      preNursing: { calories: next.calories, protein: next.protein },
      waterGoal: next.waterGoal > 0 ? next.waterGoal : DEFAULT_GOALS.waterGoal,
      caffeineGoal: next.caffeineGoal > 0 ? next.caffeineGoal : DEFAULT_GOALS.caffeineGoal,
      calories: (est ? est.tdee : (next.calories || 2000)) + NURSING_EXTRA_KCAL,
      protein: next.protein === DEFAULT_GOALS.protein ? NURSING_DEFAULT_PROTEIN : next.protein,
    };
  } else if (mode === 'gdm') {
    next.gdm = true;
    // A calorie goal left over from weight loss would be a deficit in pregnancy.
    const lifted = est && next.calories < est.tdee;
    const protein = next.protein === DEFAULT_GOALS.protein;
    if (lifted || protein) next.preGdm = {};
    if (lifted) { next.preGdm.calories = next.calories; next.calories = est.tdee; }
    if (protein) { next.preGdm.protein = next.protein; next.protein = GDM_DEFAULT_PROTEIN; }
  }
  return next;
}

export function goalsAreDefaults() {
  const g = read(KEYS.goals);
  if (!g) return true;
  // Note: sodiumGoal, fiberGoal and satFatGoal intentionally excluded — they're
  // health preferences, not macro targets derived from TDEE, so a custom
  // sodium/fiber/sat-fat goal shouldn't block the one-time TDEE auto-apply for calories/protein/carbs/fat.
  return g.calories === DEFAULT_GOALS.calories && g.protein === DEFAULT_GOALS.protein
    && g.carbs === DEFAULT_GOALS.carbs && g.fat === DEFAULT_GOALS.fat && g.addedSugars === DEFAULT_GOALS.addedSugars;
}

export function saveGoals(goals) {
  write(KEYS.goals, goals);
}

// ── Days / Meals ──

// All days live in one localStorage value. Parsing it is the expensive part, so
// the parsed object is cached and reused for as long as the stored string is
// unchanged (comparing strings is far cheaper than re-parsing; it also keeps the
// cache honest if another tab or a test writes the key directly).
// The cached object is internal: read-only for callers in this file, and
// getDay() hands out a copy so outside code can't mutate it without saving.
let daysCache = { raw: null, obj: null };

function getAllDays() {
  let raw = null;
  try { raw = localStorage.getItem(KEYS.days); } catch { return {}; }
  if (!raw) return {};
  if (raw !== daysCache.raw) {
    try {
      daysCache = { raw, obj: JSON.parse(raw) || {} };
    } catch {
      return {};
    }
  }
  return daysCache.obj;
}

function saveAllDays(days) {
  const raw = JSON.stringify(days);
  daysCache = writeRaw(KEYS.days, raw) ? { raw, obj: days } : { raw: null, obj: null };
}

export function getDay(dateStr) {
  const day = getAllDays()[dateStr];
  return day ? structuredClone(day) : {
    meals: { breakfast: [], lunch: [], dinner: [], snacks: [] },
  };
}

// Every LOCAL change to a day goes through here and is stamped, so sync can
// tell which copy of a day is newer. Cloud copies come in via mergeCloudDays.
export function saveDay(dateStr, dayData) {
  const days = getAllDays();
  days[dateStr] = { ...dayData, updatedAt: Date.now() };
  saveAllDays(days);
}

// Merge days pulled from the cloud in ONE write. The cloud copy wins unless the
// local day has an unconfirmed change (dirty) that is at least as new — then the
// local copy is kept. Returns the dates whose local copy should be pushed.
export function mergeCloudDays(cloudDays = {}) {
  const days = getAllDays();
  const dirty = getDirty();
  const toPush = [];
  for (const [date, cloud] of Object.entries(cloudDays)) {
    const local = days[date];
    const key = `day:${date}`;
    if (local && Object.prototype.hasOwnProperty.call(dirty, key)) {
      if ((local.updatedAt || 0) >= ((cloud && cloud.updatedAt) || 0)) {
        toPush.push(date);
        continue;
      }
      clearDirty(key); // another device changed this day more recently
    }
    days[date] = cloud;
  }
  // Unconfirmed local days the cloud has never seen.
  for (const key of Object.keys(dirty)) {
    if (!key.startsWith('day:')) continue;
    const date = key.slice(4);
    if (Object.prototype.hasOwnProperty.call(cloudDays, date)) continue;
    if (days[date]) toPush.push(date); else clearDirty(key);
  }
  saveAllDays(days);
  return toPush;
}

export function getWater(dateStr) {
  return getDay(dateStr).water || 0;
}

export function addGlass(dateStr) {
  const day = getDay(dateStr);
  day.water = (day.water || 0) + 1;
  saveDay(dateStr, day);
}

export function setWater(dateStr, count) {
  const day = getDay(dateStr);
  day.water = Math.max(0, count | 0);
  saveDay(dateStr, day);
}

export function addFoodToMeal(dateStr, mealType, food) {
  const day = getDay(dateStr);
  day.meals[mealType].push({
    ...food,
    id: food.id || crypto.randomUUID(),
  });
  saveDay(dateStr, day);
}

export function removeFoodFromMeal(dateStr, mealType, foodId) {
  const day = getDay(dateStr);
  day.meals[mealType] = day.meals[mealType].filter(f => f.id !== foodId);
  saveDay(dateStr, day);
}

export function updateFoodInMeal(dateStr, mealType, foodId, updates) {
  const day = getDay(dateStr);
  const idx = day.meals[mealType].findIndex(f => f.id === foodId);
  if (idx !== -1) {
    day.meals[mealType][idx] = { ...day.meals[mealType][idx], ...updates };
  }
  saveDay(dateStr, day);
}

export function updateFoodQuantity(dateStr, mealType, foodId, newServings) {
  updateFoodInMeal(dateStr, mealType, foodId, { servings: newServings });
}

// ── Favorites ──

export function getFavorites() {
  return read(KEYS.favorites) || [];
}

export function addFavorite(food) {
  const favs = getFavorites();
  // Don't add if already in favorites by name
  if (favs.some(f => f.name === food.name)) return;
  const fav = { ...food };
  delete fav.id;
  fav.favId = crypto.randomUUID();
  favs.push(fav);
  write(KEYS.favorites, favs);
}

export function removeFavorite(favId) {
  // Remove by favId, but also clean up any name-duplicates that crept in
  const name = getFavorites().find(f => f.favId === favId)?.name;
  const favs = getFavorites().filter(f => f.favId !== favId && f.name !== name);
  write(KEYS.favorites, favs);
}

export function replaceFavorites(items) {
  // Deduplicate by name when loading from cloud
  const seen = new Set();
  const deduped = (items || []).filter(f => {
    if (seen.has(f.name)) return false;
    seen.add(f.name);
    return true;
  });
  write(KEYS.favorites, deduped);
}

// ── My Foods (custom food library) ──

export function getMyFoods() {
  return read(KEYS.myFoods) || [];
}

export function saveMyFood(food) {
  const foods = getMyFoods();
  const entry = { ...food, myFoodId: crypto.randomUUID(), source: 'myfoods' };
  delete entry.id;
  foods.push(entry);
  write(KEYS.myFoods, foods);
  return entry;
}

export function deleteMyFood(myFoodId) {
  write(KEYS.myFoods, getMyFoods().filter(f => f.myFoodId !== myFoodId));
}

export function replaceMyFoods(items) {
  write(KEYS.myFoods, items);
}

// Saved meals live in the same My Foods array (so they sync with it) but are
// tagged `kind: 'meal'`. They are NOT single foods: every consumer that treats
// My Foods entries as foods must go through isMealTemplate()/the helpers below.
export function isMealTemplate(entry) {
  return !!entry && entry.kind === 'meal';
}

// Single-food search only — saved meals are searched separately (searchSavedMeals).
export function searchMyFoods(query) {
  const q = matchKey(query);
  if (!q) return [];
  return getMyFoods().filter(f => !isMealTemplate(f) && f.name && matchKey(f.name).includes(q));
}

// Case-insensitive name lookup across ALL My Foods entries (single foods and
// saved meals). Names are kept unique so search never shows twins — callers
// ask the user before replacing whatever this returns.
export function findMyFoodByName(name) {
  const key = (name || '').trim().toLowerCase();
  if (!key) return null;
  return getMyFoods().find(f => f.name && f.name.trim().toLowerCase() === key) || null;
}

// ── Saved meals (named combos stored inside My Foods) ──

const OPTIONAL_NUTRIENTS = ['sodium', 'fiber', 'saturatedFat', 'addedSugars', 'caffeine'];

// Snapshot a logged food for a saved meal. Optional nutrients are copied only
// when present — a missing value stays missing (never coerced to 0).
function snapshotMealItem(food) {
  const item = {
    name: food.name,
    servings: food.servings > 0 ? food.servings : 1,
    calories: Number(food.calories) || 0,
    protein: Number(food.protein) || 0,
    carbs: Number(food.carbs) || 0,
    fat: Number(food.fat) || 0,
  };
  if (food.brand) item.brand = food.brand;
  if (food.servingSize !== undefined) item.servingSize = food.servingSize;
  if (food.servingUnit !== undefined) item.servingUnit = food.servingUnit;
  for (const key of OPTIONAL_NUTRIENTS) {
    if (food[key] !== undefined && food[key] !== null && Number.isFinite(Number(food[key]))) {
      item[key] = Number(food[key]);
    }
  }
  return item;
}

// Save (or replace, by case-insensitive name) a saved meal.
// Returns { entry, replaced }.
export function saveMealTemplate({ name, mealType, items }) {
  const cleanName = (name || '').trim();
  const snapshot = (items || []).map(snapshotMealItem);
  const all = getMyFoods();
  const idx = all.findIndex(f => isMealTemplate(f) && f.name && f.name.toLowerCase() === cleanName.toLowerCase());
  const entry = {
    myFoodId: idx !== -1 ? all[idx].myFoodId : crypto.randomUUID(),
    source: 'myfoods',
    kind: 'meal',
    name: cleanName,
    mealType: mealType || null,
    items: snapshot,
    createdAt: new Date().toISOString(),
  };
  if (idx !== -1) all[idx] = entry; else all.push(entry);
  write(KEYS.myFoods, all);
  return { entry, replaced: idx !== -1 };
}

// Saved meals for a meal type (plus any saved with no meal type), newest first.
// With no mealType, returns all of them.
export function getSavedMeals(mealType) {
  return getMyFoods()
    .filter(f => isMealTemplate(f) && (!mealType || !f.mealType || f.mealType === mealType))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

// Name search across ALL meal types. Every whitespace-separated token must appear
// in the name (case and accents ignored), so "oat" matches "Oatmeal+".
export function searchSavedMeals(query) {
  const tokens = matchKey(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return [];
  return getSavedMeals().filter(m => {
    const name = matchKey(m.name);
    return tokens.every(t => name.includes(t));
  });
}

export function deleteSavedMeal(myFoodId) {
  write(KEYS.myFoods, getMyFoods().filter(f => !(isMealTemplate(f) && f.myFoodId === myFoodId)));
}

// Pure: macro totals for a saved meal (per-serving x servings). Display only.
// Pass `{ items }` to total an arbitrary subset (e.g. just the checked items).
export function getMealTemplateTotals(meal) {
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0, count: 0 };
  for (const item of (meal && meal.items) || []) {
    const mult = item.servings > 0 ? item.servings : 1;
    totals.calories += (item.calories || 0) * mult;
    totals.protein += (item.protein || 0) * mult;
    totals.carbs += (item.carbs || 0) * mult;
    totals.fat += (item.fat || 0) * mult;
    totals.count += 1;
  }
  return totals;
}

// Pure: expand a saved meal into fresh day-food objects (no id — addFoodToMeal
// assigns one). `skipIndexes` = items unchecked for this time.
export function mealTemplateToFoods(meal, skipIndexes = []) {
  const skip = new Set(skipIndexes);
  return ((meal && meal.items) || [])
    .map((item, i) => ({ item, i }))
    .filter(({ i }) => !skip.has(i))
    .map(({ item }) => {
      const food = { ...item };
      delete food.id;
      return food;
    });
}

export function getAllWeightEntries() {
  return read(KEYS.weight) || {};
}

// ── Weight ──

function getAllWeight() {
  return read(KEYS.weight) || {};
}

export function getWeight(dateStr) {
  return getAllWeight()[dateStr] || null;
}

export function saveWeight(dateStr, weight) {
  const all = getAllWeight();
  if (weight === null || weight === undefined || weight === '') {
    delete all[dateStr];
  } else {
    all[dateStr] = parseFloat(weight);
  }
  write(KEYS.weight, all);
}

// Replace all weight entries with cloud data (handles deletions from cloud properly)
export function replaceWeight(entries) {
  const normalized = {};
  for (const [date, weight] of Object.entries(entries || {})) {
    normalized[date] = parseFloat(weight);
  }
  write(KEYS.weight, normalized);
}

export function getWeightHistory(days = 30) {
  const all = getAllWeight();
  const entries = Object.entries(all)
    .map(([date, weight]) => ({ date, weight }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return days ? entries.slice(-days) : entries;
}

// ── Weight trend (EMA) ──
// Daily weight bounces ±1–3 lb on water/food/glycogen. The trend line — an
// exponential moving average — is the real signal; raw dailies are noise around
// it. alpha 0.25 is responsive enough for sparse (non-daily) logging while
// still smoothing the day-to-day swing. This is the primary number the UI shows.
const WEIGHT_TREND_ALPHA = 0.25;

function emaTrend(entries, alpha = WEIGHT_TREND_ALPHA) {
  let prev = null;
  return entries.map(e => {
    const trend = prev === null ? e.weight : prev + alpha * (e.weight - prev);
    prev = trend;
    return { ...e, trend };
  });
}

// Sorted entries with a `.trend` (EMA) alongside the raw `.weight`.
export function getWeightSeries(days = 0) {
  const series = emaTrend(getWeightHistory(0));
  return days ? series.slice(-days) : series;
}

export function getWeightStats() {
  const series = getWeightSeries(0); // all, with trend
  if (series.length === 0) return null;
  const last = series[series.length - 1];
  const first = series[0];
  const currentTrend = +last.trend.toFixed(1);

  // 7-day change: compare the current trend to the trend at the entry NEAREST
  // to 7 days ago (not merely the first entry inside the window, which was the
  // old bug — with a recent cluster of weigh-ins it compared today to ~today).
  // Suppress it unless that nearest entry is genuinely old enough to mean a week.
  const weekAgoTime = Date.now() - 7 * 86400000;
  let nearest = null, nearestDiff = Infinity;
  for (const e of series) {
    const diff = Math.abs(new Date(e.date + 'T12:00:00').getTime() - weekAgoTime);
    if (diff < nearestDiff) { nearestDiff = diff; nearest = e; }
  }
  const nearestDaysOld = (Date.now() - new Date(nearest.date + 'T12:00:00').getTime()) / 86400000;
  const weekChange = nearest && nearestDaysOld >= 4 ? +(currentTrend - nearest.trend).toFixed(1) : null;

  return {
    current: currentTrend,        // trend, not the noisy latest reading
    currentRaw: last.weight,      // today's actual scale number
    weekChange,
    totalChange: +(currentTrend - first.trend).toFixed(1),
    entries: series.length,
    startDate: first.date,
  };
}

export function getWeightProjection() {
  const goals = getGoals();
  const series = getWeightSeries(0);
  if (!goals.weightGoal || series.length < 2) return null;

  const target = goals.weightGoal;
  const current = +series[series.length - 1].trend.toFixed(1);

  // Already at or past goal
  const losing = target < current;
  if ((losing && current <= target) || (!losing && current >= target)) {
    return { reached: true, current, target };
  }

  // Rate = least-squares slope of the TREND over a RECENT window (not the old
  // 2-point first-vs-last-of-all-history slope, which ignored recent plateaus
  // and swung on a single noisy endpoint). Falls back to the last few points
  // when the window is sparse.
  const WINDOW_DAYS = 21;
  const lastTime = new Date(series[series.length - 1].date + 'T12:00:00').getTime();
  const cutoff = lastTime - WINDOW_DAYS * 86400000;
  let win = series.filter(e => new Date(e.date + 'T12:00:00').getTime() >= cutoff);
  if (win.length < 3) win = series.slice(-Math.min(series.length, 5));
  if (win.length < 2) return null;

  const x0 = new Date(win[0].date + 'T12:00:00').getTime();
  const xs = win.map(e => (new Date(e.date + 'T12:00:00').getTime() - x0) / 86400000);
  const ys = win.map(e => e.trend);
  const n = xs.length;
  const sx = xs.reduce((a, b) => a + b, 0);
  const sy = ys.reduce((a, b) => a + b, 0);
  const sxx = xs.reduce((a, b) => a + b * b, 0);
  const sxy = xs.reduce((a, b, i) => a + b * ys[i], 0);
  const denom = n * sxx - sx * sx;
  if (denom === 0) return null;
  const dailyChange = (n * sxy - sx * sy) / denom; // lb/day
  const windowDays = Math.max(1, Math.round(xs[xs.length - 1]));

  // Trend headed the wrong way (or flat) — can't project toward the goal.
  if (losing && dailyChange >= 0) return { noProgress: true, current, target, dailyChange: +dailyChange.toFixed(3), windowDays };
  if (!losing && dailyChange <= 0) return { noProgress: true, current, target, dailyChange: +dailyChange.toFixed(3), windowDays };

  const remaining = target - current;
  const daysToGoal = Math.ceil(Math.abs(remaining / dailyChange));

  // Local calendar date (toISOString is UTC — a day ahead in the US evening).
  const estDateStr = shiftDate(todayStr(), daysToGoal);

  return {
    current,
    target,
    dailyChange: +dailyChange.toFixed(3),
    daysToGoal,
    estDate: estDateStr,
    lbsPerWeek: +(dailyChange * 7).toFixed(1),
    windowDays,
  };
}

// ── Blood sugar (GDM mode) ──
// One flat array of readings { id, value (mg/dL), type, ts, note }, oldest first.
// Same shape and Firestore doc (data/glucose) as the retired gdm-tracker fork,
// so readings logged there come back here. The learning logic is in glucose.js.

const READING_TYPES = ['fasting', 'breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_CARB_KEYS = { breakfast: 'carbsBreakfast', lunch: 'carbsLunch', dinner: 'carbsDinner', snacks: 'carbsSnack' };

export function getGlucoseTargets() {
  const g = getGoals();
  return {
    fasting: g.glucoseFasting > 0 ? g.glucoseFasting : DEFAULT_GOALS.glucoseFasting,
    postMeal: g.glucosePostMeal > 0 ? g.glucosePostMeal : DEFAULT_GOALS.glucosePostMeal,
    window: g.postMealWindow === 2 ? 2 : 1,
  };
}

// Until Dec 2026 the app filled in 30/30/30/15 itself, and saving any goal stored it.
// That exact set without `carbsEntered` is the old default, not her care team's plan.
const OLD_CARB_DEFAULTS = { carbsBreakfast: 30, carbsLunch: 30, carbsDinner: 30, carbsSnack: 15 };

export function getMealCarbTarget(mealType) {
  const g = getGoals();
  const key = MEAL_CARB_KEYS[mealType];
  if (!key) return null;
  if (!g.carbsEntered && Object.entries(OLD_CARB_DEFAULTS).every(([k, v]) => (g[k] ?? v) === v)) return null;
  return g[key] > 0 ? g[key] : null;
}

export function hasCarbBudgets() {
  return Object.keys(MEAL_CARB_KEYS).some(m => getMealCarbTarget(m) != null);
}

export function getGlucoseReadings() {
  const arr = read(KEYS.glucose);
  return Array.isArray(arr) ? arr : [];
}

function saveAllGlucose(arr) {
  arr.sort((a, b) => a.ts - b.ts);
  write(KEYS.glucose, arr);
}

export function addGlucoseReading({ value, type, ts, note }) {
  const arr = getGlucoseReadings();
  const reading = {
    id: crypto.randomUUID(),
    value: Math.round(parseFloat(value)),
    type: READING_TYPES.includes(type) ? type : 'fasting',
    ts: ts || Date.now(),
    note: note || '',
  };
  arr.push(reading);
  saveAllGlucose(arr);
  return reading;
}

export function removeGlucoseReading(id) {
  saveAllGlucose(getGlucoseReadings().filter(r => r.id !== id));
}

// Replace all readings with the cloud copy (handles deletions).
export function replaceGlucoseReadings(items) {
  saveAllGlucose((items || [])
    .filter(r => r && r.id && typeof r.value === 'number' && r.ts)
    .map(r => ({ ...r, type: READING_TYPES.includes(r.type) ? r.type : 'fasting' })));
}

export function getGlucoseForDate(dateStr) {
  return getGlucoseReadings().filter(r => {
    const d = new Date(r.ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` === dateStr;
  });
}

// ── History Search ──

export function searchHistory(query) {
  const q = matchKey(query);
  if (!q) return [];
  const days = getAllDays();
  const seen = new Set();
  const results = [];

  // Walk days newest-first
  const sortedDates = Object.keys(days).sort().reverse();
  for (const date of sortedDates) {
    const day = days[date];
    for (const mealType of Object.keys(day.meals || {})) {
      for (const food of day.meals[mealType]) {
        if (!food.name) continue;
        const key = food.name.toLowerCase();
        if (seen.has(key)) continue;
        if (!matchKey(food.name).includes(q)) continue;
        seen.add(key);
        results.push({ ...food, source: food.source || 'history' });
      }
    }
  }
  return results;
}

// Get the blocklist of foods hidden from recents
function getHiddenRecents() {
  return read(KEYS.hiddenRecents) || {};
}

// Add a food to the hidden recents blocklist (prevents it from appearing in recents)
export function hideRecentFood(mealType, foodName) {
  const hidden = getHiddenRecents();
  if (!hidden[mealType]) hidden[mealType] = new Set();
  if (typeof hidden[mealType] === 'object' && !Array.isArray(hidden[mealType]) && !(hidden[mealType] instanceof Set)) {
    // Convert from serialized array back to Set
    hidden[mealType] = new Set(hidden[mealType]);
  } else if (Array.isArray(hidden[mealType])) {
    hidden[mealType] = new Set(hidden[mealType]);
  } else if (!(hidden[mealType] instanceof Set)) {
    hidden[mealType] = new Set();
  }
  hidden[mealType].add(foodName.toLowerCase());
  // Convert Sets to arrays for JSON serialization
  const serialized = {};
  for (const [type, names] of Object.entries(hidden)) {
    serialized[type] = Array.from(names);
  }
  write(KEYS.hiddenRecents, serialized);
}

export function getRecentFoodsByMealType(mealType, limit = 20) {
  const days = getAllDays();
  const seen = new Set();
  const hidden = getHiddenRecents();
  const hiddenNames = new Set((hidden[mealType] || []).map(n => n.toLowerCase()));
  const results = [];

  // Walk days newest-first
  const sortedDates = Object.keys(days).sort().reverse();
  for (const date of sortedDates) {
    if (results.length >= limit) break;
    const day = days[date];
    const meals = day.meals || {};
    const mealsInType = meals[mealType] || [];

    for (const food of mealsInType) {
      if (!food.name) continue;
      const key = food.name.toLowerCase();
      if (seen.has(key)) continue;
      if (hiddenNames.has(key)) continue;  // Skip blocklisted foods
      seen.add(key);
      results.push({ ...food, source: food.source || 'history' });
      if (results.length >= limit) break;
    }
  }
  return results;
}

// Hide a food from recents without deleting historical data
// NOTE: This uses a blocklist, so historical meal data is preserved
export function removeRecentFood(mealType, foodName) {
  hideRecentFood(mealType, foodName);
}

// ── Daily Totals ──

// `mealTypes` limits the total to those meals (default: the whole day).
export function getDayTotals(dateStr, mealTypes = null) {
  const day = getDay(dateStr);
  // sodiumIncomplete: true if ANY logged food has no known sodium value. The
  // sodium total only sums what's known — it must never silently read as a
  // safe number when part of the day is actually unknown. See CLAUDE.md
  // "never fake a zero" guardrail.
  // fiberIncomplete / satFatIncomplete follow the same rule (an unknown is not a zero).
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0, addedSugars: 0, sodium: 0, sodiumIncomplete: false, fiber: 0, fiberIncomplete: false, saturatedFat: 0, satFatIncomplete: false, caffeine: 0, caffeineIncomplete: false };
  for (const mealType of Object.keys(day.meals)) {
    if (mealTypes && !mealTypes.includes(mealType)) continue;
    for (const food of day.meals[mealType]) {
      // Enrich food with latest COMMON_FOODS data (fills in missing fields like addedSugars)
      const commonFood = getCommonFood(food.name);
      const enriched = commonFood ? { ...commonFood, ...food } : food;

      const mult = enriched.servings || 1;
      totals.calories += (enriched.calories || 0) * mult;
      totals.protein += (enriched.protein || 0) * mult;
      totals.carbs += (enriched.carbs || 0) * mult;
      totals.fat += (enriched.fat || 0) * mult;
      totals.addedSugars += (enriched.addedSugars || 0) * mult;
      if (enriched.sodium === undefined || enriched.sodium === null) {
        totals.sodiumIncomplete = true;
      } else {
        totals.sodium += enriched.sodium * mult;
      }
      if (enriched.fiber === undefined || enriched.fiber === null) {
        totals.fiberIncomplete = true;
      } else {
        totals.fiber += enriched.fiber * mult;
      }
      if (enriched.saturatedFat === undefined || enriched.saturatedFat === null) {
        totals.satFatIncomplete = true;
      } else {
        totals.saturatedFat += enriched.saturatedFat * mult;
      }
      // Caffeine: most foods have none, so a missing value only makes the total
      // incomplete when the food is one that very likely contains it.
      if (enriched.caffeine === undefined || enriched.caffeine === null) {
        if (likelyHasCaffeine(enriched.name)) totals.caffeineIncomplete = true;
      } else {
        totals.caffeine += enriched.caffeine * mult;
      }
    }
  }
  totals.calories = Math.round(totals.calories);
  totals.protein = Math.round(totals.protein);
  totals.carbs = Math.round(totals.carbs);
  totals.fat = Math.round(totals.fat);
  totals.addedSugars = Math.round(totals.addedSugars);
  totals.sodium = Math.round(totals.sodium);
  totals.fiber = Math.round(totals.fiber * 10) / 10;
  totals.saturatedFat = Math.round(totals.saturatedFat * 10) / 10;
  totals.caffeine = Math.round(totals.caffeine);
  return totals;
}

// ── Multi-day Analytics ──

export function getLast7Days(fromDate = null) {
  if (fromDate === null || fromDate === undefined) {
    fromDate = todayStr();
  }
  const days = [];
  for (let i = 0; i < 7; i++) {
    days.unshift(shiftDate(fromDate, -i));
  }
  return days;
}

export function getFoodsForRange(startDate, endDate) {
  const foods = [];

  // Iterate through all dates between startDate and endDate
  const current = new Date(startDate + 'T12:00:00');
  const end = new Date(endDate + 'T12:00:00');

  while (current <= end) {
    const y = current.getFullYear();
    const m = String(current.getMonth() + 1).padStart(2, '0');
    const day = String(current.getDate()).padStart(2, '0');
    const dateStr = `${y}-${m}-${day}`;

    const dayData = getDay(dateStr);
    for (const mealType of Object.keys(dayData.meals || {})) {
      for (const food of dayData.meals[mealType]) {
        foods.push({
          ...food,
          date: dateStr,
          mealType: mealType,
        });
      }
    }

    current.setDate(current.getDate() + 1);
  }

  return foods;
}

export function getStreak() {
  let streak = 0;
  const days = getAllDays();
  // Local calendar dates (toISOString is UTC — in the US evening it's already
  // "tomorrow", which put the today-may-be-empty grace on the wrong day).
  const today = todayStr();
  for (let i = 0; i < 365; i++) {
    const day = days[shiftDate(today, -i)];
    const total = Object.values((day && day.meals) || {}).reduce((sum, arr) => sum + (arr?.length || 0), 0);
    if (total === 0) {
      // Allow today to be empty without breaking streak
      if (i === 0) continue;
      break;
    }
    streak++;
  }
  return streak;
}
