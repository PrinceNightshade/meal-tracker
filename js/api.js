// api.js — Nutrition API integration (USDA FoodData Central + Open Food Facts)
import { COMMON_FOODS } from './common-foods.js';
import { NAMED_DISHES } from './named-dishes.js';
import { logError } from './errorlog.js';
import { textKey, matchKey, startsWord } from './text-key.js';

const USDA_BASE = 'https://api.nal.usda.gov/fdc/v1';
const OFF_BASE = 'https://world.openfoodfacts.org'; // production API (CORS-enabled); the .net staging box 502s

// Map locale region codes to Open Food Facts country tags
const OFF_COUNTRY_TAGS = {
  US: 'en:united-states',
  CA: 'en:canada',
  GB: 'en:united-kingdom',
  AU: 'en:australia',
  NZ: 'en:new-zealand',
  IE: 'en:ireland',
  FR: 'en:france',
  DE: 'en:germany',
  ES: 'en:spain',
  IT: 'en:italy',
  MX: 'en:mexico',
  BR: 'en:brazil',
  IN: 'en:india',
  JP: 'en:japan',
};

function detectOffCountryTag() {
  const lang = (navigator.language || navigator.languages?.[0] || '').toUpperCase();
  const region = lang.split('-')[1]; // "EN-US" → "US"
  return region ? (OFF_COUNTRY_TAGS[region] || null) : null;
}

// Parse Open Food Facts `serving_size` strings into a {size, unit} pair.
// Examples:
//   "1 burrito (170g)" → { size: 1, unit: 'burrito (170g)' }
//   "28 g"             → { size: 28, unit: 'g' }
//   "1 pouch (90g)"    → { size: 1, unit: 'pouch (90g)' }
//   "5.5 oz"           → { size: 5.5, unit: 'oz' }
//   ""                 → { size: '', unit: '' }
// Falls back to using `serving_quantity` (always grams) if the label is empty.
export function parseServingLabel(label, fallbackQty) {
  const trimmed = (label || '').trim();
  const m = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (m) {
    const size = Math.round(parseFloat(m[1].replace(',', '.')) * 10) / 10;
    const unit = m[2].trim() || 'serving';
    return { size, unit };
  }
  if (trimmed) return { size: 1, unit: trimmed };
  // No usable label — fall back to grams from serving_quantity (numeric)
  const qty = parseFloat(fallbackQty);
  if (qty && isFinite(qty)) return { size: Math.round(qty * 10) / 10, unit: 'g' };
  return { size: '', unit: '' };
}

// Free USDA API key — public data, no billing
const USDA_API_KEY = 'HGLL5EFe4RWMraaWCSRDqtZdl131ajiERSfuQPcu';

// Nutrient IDs in USDA data
const NUTRIENT_MAP = {
  1008: 'calories',  // Energy (kcal)
  1003: 'protein',   // Protein
  1005: 'carbs',     // Carbohydrate
  1004: 'fat',       // Total fat
  1093: 'sodium',    // Sodium, Na (mg) — already in mg, no conversion needed
  1079: 'fiber',     // Fiber, total dietary (g) — absent = unknown, never coerced to 0
  1057: 'caffeine',  // Caffeine (mg) — absent = unknown
  1258: 'saturatedFat', // Fatty acids, total saturated (g) — absent = unknown, never coerced to 0
};

function extractNutrients(foodNutrients) {
  const result = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  for (const n of foodNutrients) {
    const id = n.nutrientId || n.nutrient?.id;
    const key = NUTRIENT_MAP[id];
    if (key) {
      result[key] = Math.round((n.value || 0) * 10) / 10;
    }
  }
  return result;
}

// Caffeine (mg) from Open Food Facts. OFF normalises nutriments to grams, so
// caffeine_100g = 0.032 means 32 mg. Returns null when absent or implausible
// (over 1 g per 100 g / serving is a data-entry error, not a food).
function extractCaffeineMgFromOFF(nutriments, suffix) {
  const g = nutriments[`caffeine_${suffix}`];
  if (g == null || g === '' || isNaN(Number(g))) return null;
  const mg = Number(g) * 1000;
  if (mg < 0 || mg > 1000) return null;
  return Math.round(mg);
}

// Extract dietary fiber (g) from Open Food Facts data (fiber_100g / fiber_serving,
// already in grams). Returns null (unknown), never a fabricated 0 — same
// "never fake a zero" rule as sodium.
function extractFiberGFromOFF(nutriments, suffix) {
  const fiberG = nutriments[`fiber_${suffix}`];
  if (fiberG == null || fiberG === '' || isNaN(Number(fiberG))) return null;
  return Math.round(Number(fiberG) * 10) / 10;
}

// Extract saturated fat (g) from Open Food Facts data (saturated-fat_serving /
// saturated-fat_100g — note the HYPHEN in OFF's key — already in grams). Returns
// null (unknown), never a fabricated 0 — same "never fake a zero" rule as sodium.
function extractSaturatedFatGFromOFF(nutriments, suffix) {
  const satG = nutriments[`saturated-fat_${suffix}`];
  if (satG == null || satG === '' || isNaN(Number(satG))) return null;
  return Math.round(Number(satG) * 10) / 10;
}

// Extract sodium (mg) from Open Food Facts data. OFF stores sodium in grams
// (sodium_100g) or, more often, only salt (salt_100g). Salt is ~2.5x sodium
// by mass (NaCl → Na), so sodium_g = salt_g / 2.5. Returns null (unknown),
// never a fabricated 0 — see the "never fake a zero" guardrail in CLAUDE.md.
function extractSodiumMgFromOFF(nutriments, suffix) {
  const sodiumG = nutriments[`sodium_${suffix}`];
  if (sodiumG != null) return Math.round(sodiumG * 1000);
  const saltG = nutriments[`salt_${suffix}`];
  if (saltG != null) return Math.round((saltG / 2.5) * 1000);
  return null;
}


// Canonical dedup key for a food name: lowercase, accents and punctuation dropped —
// so "Coca-Cola", "coca cola " and "Coca‑Cola" merge. Keeps every alphabet.
export const normalizeFoodKey = textKey;

// ── Match strength ──
// Local search (COMMON_FOODS, My Foods, history) already requires every typed word,
// but USDA / Open Food Facts are fuzzy: "tj mandarin chicken" brings back plain
// chicken thighs. A result is a STRONG match when every meaningful word of the
// query starts a word of its name or brand ("chick" → "chicken", "joes" → "Joe's",
// "eggs" → "egg"); anything else is LOOSE. The add sheet folds loose matches away
// and moves "Look it up with AI" up when nothing is strong.
const MATCH_STOPWORDS = new Set(['a', 'an', 'the', 'of', 'with', 'and', 'in', 'on', 'w', 'for', 'my', 'some']);

export function queryTokens(query) {
  return matchKey(query).split(' ').filter(w => w && !MATCH_STOPWORDS.has(w));
}

export function isStrongMatch(query, food) {
  const tokens = queryTokens(query);
  if (!tokens.length) return true;
  const words = matchKey(`${food && food.name} ${(food && food.brand) || ''}`);
  return tokens.every((t) => {
    const stems = [t];
    if (t.length > 3 && t.endsWith('es')) stems.push(t.slice(0, -2));
    if (t.length > 3 && t.endsWith('s')) stems.push(t.slice(0, -1));
    return stems.some(s => startsWord(words, s));
  });
}

/** Split foods into { strong, loose } for `query`, keeping each list's order. */
export function partitionByMatch(query, foods) {
  const strong = [];
  const loose = [];
  for (const f of foods || []) (isStrongMatch(query, f) ? strong : loose).push(f);
  return { strong, loose };
}

// What each COMMON_FOODS entry is searched by: its name plus its tags, which carry
// other spellings and the name in its own script ("krapow", "kra pao", "ผัดกะเพรา").
let commonIndex = null;

// Every meaningful typed word has to appear. Foods where each word STARTS a word come
// first; a match inside a word ("melon" in "watermelon") still counts, after them —
// so "mole" opens on Chicken Mole, not guacamole.
export function searchCommonFoods(query) {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const exactKey = matchKey(query);
  if (!commonIndex) commonIndex = COMMON_FOODS.map(f => matchKey(`${f.name} ${f.tags}`));
  const exact = [];
  const whole = [];
  const inside = [];
  COMMON_FOODS.forEach(({ tags, ...food }, i) => {
    const key = commonIndex[i];
    if (matchKey(food.name) === exactKey) exact.push(food);
    else if (tokens.every(t => startsWord(key, t))) whole.push(food);
    else if (tokens.every(t => key.includes(t))) inside.push(food);
  });
  return [...exact, ...whole, ...inside];
}

// Look up a food in COMMON_FOODS by exact name match (case-insensitive)
// Returns the food entry or null if not found
export function getCommonFood(foodName) {
  if (!foodName) return null;
  const nameLower = foodName.toLowerCase();
  return COMMON_FOODS.find(f => f.name.toLowerCase() === nameLower) || null;
}

// Lower-sodium swap, shown as a soft note in the serving picker for a salty pick.
// A short hand-written list on purpose: it used to be guessed from shared words, which
// offered soy milk for soy sauce and a 1,050 mg sandwich for a Reuben. A swap must be
// the same kind of food, low in sodium outright (LOW_SODIUM_MG) and hold its protein.
// Mixed dishes and anything unlisted get no suggestion.
export const LOW_SODIUM_MG = 140; // FDA "low sodium", per serving
const SODIUM_SWAPS = [
  { is: /\bcottage cheese\b/, to: 'Greek Yogurt (plain, nonfat)' },
  { is: /\bchicken\b.*\b(rotisserie|nuggets?|tenders?|strips?|fried|breaded|popcorn|deli|sliced|pieces)\b|\b(rotisserie|fried|breaded|popcorn|deli|sliced)\b.*\bchicken\b/, to: 'Chicken Breast (grilled)' },
  { is: /\bturkey\b.*\b(deli|sliced|slices|smoked|honey)\b|\b(deli|sliced|smoked|honey)\b.*\bturkey\b/, to: 'Turkey Breast (roasted)' },
  { is: /\b(ham|canadian bacon|pulled pork)\b/, not: /\b(turkey|chicken|beef|lamb|halal|kosher)\b/, to: 'Pork Tenderloin (roasted)' },
  { is: /\blox\b|\b(smoked|teriyaki|cured|canned)\b.*\bsalmon\b|\bsalmon\b.*\b(smoked|teriyaki|cured|canned)\b/, to: 'Salmon (baked/grilled)' },
  { is: /\bamerican cheese\b|\bcheese (slices?|singles?)\b/, to: 'Swiss Cheese' },
  { is: /\bmashed potato(es)?\b|\broasted potatoes\b/, to: 'Baked Potato (plain)' },
];
const MIXED_DISH = /\b(and|with|in|on|sandwich|\w*burger|wrap|subs?|hoagie|pizza|salad|soup|stew|chowder|broth|tacos?|burrito|quesadilla|enchiladas?|nachos|bowl|pasta|rice|noodles?|mein|omelet(te)?|quiche|casserole|bagel|croissant|biscuit|toast|melt|pie|plate|platter|meal|dinner|sauce|gravy|dip|spread|curry|masala|parm\w*|steak|fries|sushi|roll|eggs?|jerky|bacon bits)\b/;
const MEATLESS = /\b(vegan|vegetarian|veggie|plant|meatless|meat free|tofu|soy|impossible|beyond|dairy free)\b/;

export function findLowerSodiumSwap(food) {
  if (!food || food.sodium == null || food.sodium <= 0 || namedDishes.has(food.name)) return null;
  const key = normalizeFoodKey(food.name);
  if (/[&+]/.test(food.name) || MIXED_DISH.test(key) || MEATLESS.test(key)) return null;
  const rule = SODIUM_SWAPS.find(r => r.is.test(key) && !(r.not && r.not.test(key)));
  const swap = rule && getCommonFood(rule.to);
  if (!swap || swap.sodium == null || swap.sodium > LOW_SODIUM_MG) return null;
  if (swap.sodium > food.sodium * 0.5) return null; // a real cut, not a marginal one
  if ((swap.protein || 0) < (food.protein || 0) * 0.85) return null;
  const { tags, ...clean } = swap;
  return clean;
}
const namedDishes = new Set(NAMED_DISHES.map(f => f.name));

// ── USDA FoodData Central ──

// Fetch results from USDA + Open Food Facts only (no local data).
// Returns deduped list ordered: USDA generic → OFF branded → USDA branded.
export async function searchFoodsFromAPI(query, pageSize = 15, alreadySeen = new Set()) {
  if (!query || query.trim().length < 2) return [];

  const [usdaResults, offResults] = await Promise.all([
    searchUSDA(query, pageSize),
    searchOpenFoodFacts(query, pageSize),
  ]);

  const usdaGeneric = usdaResults.filter(f => f._dataType !== 'Branded');
  const usdaBranded = usdaResults.filter(f => f._dataType === 'Branded');

  const seen = new Set(alreadySeen);
  const merged = [];

  function addAll(list) {
    for (const { _dataType, ...food } of list) {
      const key = normalizeFoodKey(food.name);
      if (!seen.has(key)) { seen.add(key); merged.push(food); }
    }
  }

  addAll(usdaGeneric);
  addAll(offResults);
  addAll(usdaBranded);

  return merged.slice(0, pageSize);
}

async function searchUSDA(query, pageSize = 15) {
  try {
    const res = await fetch(`${USDA_BASE}/foods/search?api_key=${USDA_API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        pageSize: 50,
        dataType: ['Foundation', 'SR Legacy', 'Branded'],
      }),
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (body?.error?.code === 'OVER_RATE_LIMIT') {
        console.warn('USDA rate limited');
      }
      // Fixed message (no query) so repeats dedupe to one entry with a rising count.
      logError('usda-search', new Error(`USDA search HTTP ${res.status}${body?.error?.code ? ' ' + body.error.code : ''}`));
      return [];
    }

    const data = await res.json();
    if (!data.foods) return [];

    const queryLower = query.toLowerCase();
    const queryWords = queryLower.split(/\s+/);
    const seen = new Set();

    return data.foods
      .filter(food => {
        if (seen.has(food.fdcId)) return false;
        seen.add(food.fdcId);
        return true;
      })
      .map(food => {
        const nutrients = extractNutrients(food.foodNutrients);
        const descLower = (food.description || '').toLowerCase();

        let score = 0;
        if (food.dataType === 'Foundation') score -= 20;
        else if (food.dataType === 'SR Legacy') score -= 15;

        if (descLower === queryLower) score -= 40;
        else if (descLower.startsWith(queryLower + ',') || descLower.startsWith(queryLower + ' ')) score -= 30;
        else if (descLower.startsWith(queryLower)) score -= 25;

        const allWordsMatch = queryWords.every(w => descLower.includes(w));
        if (allWordsMatch) score -= 10;

        if (descLower.length <= queryLower.length + 5) score -= 15;
        else if (descLower.length > 80) score += 10;

        const descWords = descLower.split(/[\s,]+/).filter(Boolean);
        const foodCategories = ['cookie', 'cookies', 'gelato', 'almonds', 'cake', 'cupcake',
          'cupcakes', 'meringue', 'meringues', 'candy', 'chocolate', 'bar', 'crisp',
          'wafer', 'ice cream', 'yogurt', 'cereal', 'mix'];
        if (foodCategories.some(cat => descWords.includes(cat))) score += 15;

        return {
          name: formatFoodName(food.description),
          brand: food.brandName || food.brandOwner || null,
          servingSize: food.servingSize || 100,
          servingUnit: food.servingSizeUnit || 'g',
          ...nutrients,
          source: 'usda',
          fdcId: food.fdcId,
          _score: score,
          _dataType: food.dataType,
        };
      })
      .sort((a, b) => a._score - b._score)
      .slice(0, pageSize)
      .map(({ _score, ...food }) => food); // keep _dataType for merge split, stripped later
  } catch (e) {
    logError('usda-search', e);
    return [];
  }
}

function formatFoodName(name) {
  if (!name) return 'Unknown';
  name = name.trim();
  // USDA names are often ALL CAPS — title-case them
  if (name === name.toUpperCase() && name.length > 3) {
    return name.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  }
  return name;
}

// ── Open Food Facts (text search) ──

async function searchOpenFoodFacts(query, pageSize = 15) {
  try {
    const countryTag = detectOffCountryTag();
    const params = new URLSearchParams({
      search_terms: query,
      search_simple: '1',
      action: 'process',
      json: '1',
      page_size: String(pageSize),
      fields: 'product_name,brands,serving_quantity,serving_size,nutriments',
      ...(countryTag && {
        tagtype_0: 'countries',
        tag_contains_0: 'contains',
        tag_0: countryTag,
      }),
    });
    const res = await fetch(`${OFF_BASE}/cgi/search.pl?${params}`);
    if (!res.ok) {
      logError('off-search', new Error(`Open Food Facts search HTTP ${res.status}`));
      return [];
    }

    const data = await res.json();
    if (!data.products) return [];

    return data.products
      .filter(p => p.product_name && p.nutriments)
      .map(p => {
        const nm = p.nutriments || {};
        // OFF stores per-serving values with _serving suffix, fall back to per-100g
        const hasPer100g = nm['energy-kcal_100g'] != null;
        const hasPerServing = nm['energy-kcal_serving'] != null;

        let calories, protein, carbs, fat, sodium, fiber, saturatedFat, caffeine, servingSize, servingUnit;

        if (hasPerServing) {
          calories = Math.round(nm['energy-kcal_serving'] || 0);
          protein = Math.round((nm.proteins_serving || 0) * 10) / 10;
          carbs = Math.round((nm.carbohydrates_serving || 0) * 10) / 10;
          fat = Math.round((nm.fat_serving || 0) * 10) / 10;
          sodium = extractSodiumMgFromOFF(nm, 'serving');
          fiber = extractFiberGFromOFF(nm, 'serving');
          saturatedFat = extractSaturatedFatGFromOFF(nm, 'serving');
          caffeine = extractCaffeineMgFromOFF(nm, 'serving');
          // Use the full `serving_size` label (e.g. "1 burrito (170g)") rather than
          // grafting the gram qty onto the first matched word (which produced "170 burrito").
          ({ size: servingSize, unit: servingUnit } = parseServingLabel(p.serving_size, p.serving_quantity));
        } else if (hasPer100g) {
          calories = Math.round(nm['energy-kcal_100g'] || 0);
          protein = Math.round((nm.proteins_100g || 0) * 10) / 10;
          carbs = Math.round((nm.carbohydrates_100g || 0) * 10) / 10;
          fat = Math.round((nm.fat_100g || 0) * 10) / 10;
          sodium = extractSodiumMgFromOFF(nm, '100g');
          fiber = extractFiberGFromOFF(nm, '100g');
          saturatedFat = extractSaturatedFatGFromOFF(nm, '100g');
          caffeine = extractCaffeineMgFromOFF(nm, '100g');
          servingSize = 100;
          servingUnit = 'g';
        } else {
          return null;
        }

        // Skip entries with zero calories and zero macros (bad data)
        if (calories === 0 && protein === 0 && carbs === 0 && fat === 0) return null;

        return {
          name: formatFoodName(p.product_name),
          brand: p.brands || null,
          servingSize,
          servingUnit,
          calories,
          protein,
          carbs,
          fat,
          ...(sodium != null && { sodium }),
          ...(fiber != null && { fiber }),
          ...(saturatedFat != null && { saturatedFat }),
          ...(caffeine != null && { caffeine }),
          source: 'openfoodfacts',
        };
      })
      .filter(Boolean);
  } catch (e) {
    // The OFF text-search outage (503 / no CORS header) lands here as a TypeError
    // on every search; the log dedupes it to one entry with a rising count.
    logError('off-search', e);
    return [];
  }
}

// ── Open Food Facts (barcode lookup) ──

export async function lookupBarcode(barcode) {
  const url = `${OFF_BASE}/api/v2/product/${barcode}.json`;
  const res = await fetch(url);
  if (!res.ok) {
    // 404 = barcode simply isn't in the database; anything else is a real failure.
    if (res.status !== 404) logError('off-barcode', new Error(`Open Food Facts barcode HTTP ${res.status}`));
    return null;
  }

  const data = await res.json();
  if (data.status !== 1 || !data.product) return null;

  const p = data.product;
  const nm = p.nutriments || {};

  let calories, protein, carbs, fat, sodium, fiber, saturatedFat, caffeine, servingSize, servingUnit;

  if (nm['energy-kcal_serving'] != null) {
    // Prefer per-serving values — calories shown match the package label
    calories = Math.round(nm['energy-kcal_serving'] || 0);
    protein  = Math.round((nm.proteins_serving       || 0) * 10) / 10;
    carbs    = Math.round((nm.carbohydrates_serving  || 0) * 10) / 10;
    fat      = Math.round((nm.fat_serving            || 0) * 10) / 10;
    sodium   = extractSodiumMgFromOFF(nm, 'serving');
    fiber    = extractFiberGFromOFF(nm, 'serving');
    saturatedFat = extractSaturatedFatGFromOFF(nm, 'serving');
    caffeine = extractCaffeineMgFromOFF(nm, 'serving');
    ({ size: servingSize, unit: servingUnit } = parseServingLabel(p.serving_size, p.serving_quantity));
  } else {
    // Fall back to per-100g
    calories = Math.round(nm['energy-kcal_100g'] || nm['energy-kcal'] || 0);
    protein  = Math.round((nm.proteins_100g      || 0) * 10) / 10;
    carbs    = Math.round((nm.carbohydrates_100g || 0) * 10) / 10;
    fat      = Math.round((nm.fat_100g           || 0) * 10) / 10;
    sodium   = extractSodiumMgFromOFF(nm, '100g');
    fiber    = extractFiberGFromOFF(nm, '100g');
    saturatedFat = extractSaturatedFatGFromOFF(nm, '100g');
    caffeine = extractCaffeineMgFromOFF(nm, '100g');
    servingSize = 100;
    servingUnit = 'g';
  }

  return {
    name: p.product_name || 'Unknown Product',
    brand: p.brands || null,
    servingSize,
    servingUnit,
    calories,
    protein,
    carbs,
    fat,
    ...(sodium != null && { sodium }),
    ...(fiber != null && { fiber }),
    ...(saturatedFat != null && { saturatedFat }),
    ...(caffeine != null && { caffeine }),
    source: 'openfoodfacts',
    barcode,
  };
}

// ── Debounce helper ──

export function debounce(fn, ms = 300) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
