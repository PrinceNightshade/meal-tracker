# Meal Tracker — Project Guide

## What this app is
A PWA meal tracker focused on weight loss and blood-pressure-friendly (DASH-style) eating. Users log meals by meal type (Breakfast, Lunch, Dinner, Snacks), track calories and macros against daily goals, log weight over time, and favorite foods for quick re-entry. Deployed to GitHub Pages at `PrinceNightshade/meal-tracker`. No backend — Firebase for auth/sync, localStorage as the primary data store.

## Tech stack
- Vanilla JS (ES modules), no framework
- Firebase (Auth + Firestore) for sign-in and cloud sync
- Service Worker for PWA/offline support
- GitHub Pages for hosting (`/meal-tracker` base path)
- Open Food Facts + USDA FoodData Central APIs for food search
- CSS custom properties for theming (light/dark/purple)

## Key architectural decisions

**Auth: popup-only, no redirect.**
`signInWithRedirect` was removed entirely. iOS Safari's ITP breaks the redirect flow on `firebaseapp.com`. Popup works in iOS 16.4+ standalone PWA via SFSafariViewController.

**Food search: two-phase.**
Phase 1 (instant): `COMMON_FOODS` local array (~670 entries) + My Foods + history render immediately. Phase 2 (background): USDA + Open Food Facts APIs fetch only if local results < 8. This keeps search feeling instant for common foods. **Strong vs loose (Dec 2026):** online results are split by `partitionByMatch` (`api.js`) — strong = every meaningful typed word starts a word of the name/brand (apostrophes, plurals and prefixes tolerated); local results are always strong. Order: saved meals → strong (local, saved AI answers, strong online) → a quiet "Not it? Look it up with AI" row → loose online matches folded behind "Show N loose matches". With no strong match, the prominent "Look it up with AI" card takes the top slot instead — it never sits under a pile of loose results.

**COMMON_FOODS array.**
Curated local food data in `js/common-foods.js` (imported by `js/api.js`), ~670 entries (66 of them from `js/named-dishes.js`) including a `PCC Hot Bar` section. Always wins over API results in ranking. Covers whole foods, common meals (fajitas, tikka masala, pad thai, etc.), and branded staples. When expanding, use natural serving units (1 cup, 1 slice, etc.) not raw grams.

**Dishes go by their own names (Dec 2026).**
Real name first, then a short plain description: "Pad Krapow (Thai basil chicken with rice)" — the name survives when a row is cut off. 66 such dishes live in `js/named-dishes.js`, which is **generated** by `node tools/named-dishes.mjs`; that tool holds every source (USDA FNDDS survey foods, Thai Express's published sheet, or a recipe worked out from USDA ingredients), so edit there, never the output (a test checks they match). `tags` carry other spellings and the name in its own script. Calculated dishes have calories and macros only; sodium is also left out where USDA's recipe is implausibly unsalted (biryani, ceviche, plantains…). Named dishes are kept out of `findLowerSodiumSwap`, whose word matching is too loose for them. **Matching goes through `js/text-key.js`** (`textKey` / `matchKey`): accents fold, every alphabet keeps its letters. Never strip names to a–z again — that made all Thai/Korean/Persian names one key, so search deduped them together and GDM learning pooled their readings. The Cloud Function's `cacheKey` is a copy (test checks they agree). `searchCommonFoods` ranks exact name → word starts → matches inside a word.
**AI names:** the prompt asks for the dish's own name; a name the user typed wins; when unsure it gives a plain description and puts the possibility in the note, never a guess. The name is editable on the review sheet (single and multi-item).

**Service worker versioning.**
Cache key is auto-generated from the git commit SHA during CI deploy (`meal-tracker-<sha>`). No manual version bumps needed. The update banner (`#update-banner`) detects waiting SWs and prompts users to reload. Logic lives in `js/sw-manager.js`.

**Ring colors.**
Red = far from goal (0–49%), Yellow = getting there (50–84%), Green = on track (85–100%), Red = overshot (>100%).

**Favorites are meal-type scoped.**
Each favorite stores a `mealType` field. Favorites filter to the current meal type in the add modal. Legacy favorites (no `mealType`) show in all meals.

**Dismiss-with-X is sticky.**
Clicking the × on a recent or favorite adds the food name to `mt_hidden_recents[mealType]` (a per-meal-type blocklist in localStorage). Dismissed foods never re-appear in recents until the user re-adds them via search. Dismissing a favorite removes it from favorites **and** adds it to the blocklist — so the food doesn't pop back tomorrow as a "recent." Logic in `js/store.js` (`removeRecentFood`, `getRecentFoodsByMealType`).

**Goals page autosaves.**
No Save buttons — every input saves on blur, every toggle/select saves on change. A green border briefly flashes the field as confirmation. The first time the profile is fully filled in (sex + birth year + height) and goals are still at defaults, TDEE-derived goals are auto-applied with a toast.

**Profile sheet (top-right).**
Theme toggle and auth controls live in a single bottom-sheet opened from the top-right `#btn-profile` button. Theme has three states: Light / Dark / Auto (Auto follows OS via `prefers-color-scheme`). Replaces the previous separate `theme-toggle` + `auth-btn` chrome that crowded the date row.

**Multi-add from recents/favorites.**
Each row in the recents/favorites sections shows a checkbox. Selecting any row reveals a sticky bottom action bar (`.multi-add-bar`) inside the modal: "N selected | Clear | Add N to Breakfast." Bulk-add closes the modal after pushing all items. Tapping the row body (anywhere except the checkbox or X) still goes straight to the serving picker for the single-add flow.

**Wellness (movement + sleep) was REMOVED in Dec 2026.**
Shelved in Nov 2026 because the Apple Health hookup never worked on Eric's phone, then removed: `js/wellness.js`, the hidden Daily strip and Goals import section, the sleep/steps opportunity detectors, the launch-time pull of `users/{uid}/wellness`, and the `syncWellness` Cloud Function (its shared-secret auth could write any user's data). Everything is in git history. Two decisions still stand if it's ever revived: ingest through **Apple Health as the aggregator** (Garmin has no consumer API; a native iOS app could read HealthKit directly), and movement/sleep are **context, never a budget** — never convert workouts into "calories earned" (see the Apple Health backlog note on the compensation effect). Users who imported data still have an unused `mt_wellness` key in localStorage; it's harmless.

**Sodium / blood-pressure awareness.**
Eric is pre-hypertensive; sodium is tracked as the #1 dietary lever for BP (DASH pattern), alongside added sugar. Both are "keep under" limit nutrients and sit in the Daily grid's KEEP UNDER row (see "Macro hierarchy" below), both inverse-colored via `renderMacroCard(..., inverse=true)` (green → amber → red → purple-when-over; sodium and sugar share the identical logic). `sodiumGoal` defaults to 2300 mg with a 1500 mg "blood-pressure" preset in Goals. Sodium is **context, never a budget** — no medical claims (framed as DASH / general wellness), no calories-earned. **Never fake a zero:** unknown sodium stays `null` (card shows a "~" prefix + a missing-data hint), never coerced to 0 — a fake 0 reads as "safe" when it's really "unknown." Values parsed from Open Food Facts (`sodium_100g`, `salt_100g/2.5` fallback) + USDA (nutrient 1093); ~318 `COMMON_FOODS` backfilled from real label/USDA data. The at-log flag (serving picker, ≥460 mg or ≥20% of remaining budget) suggests a **protein-aware** lower-sodium swap — deliberately avoiding salty high-protein convenience foods (the trap, since protein goals are often missed). Two `opportunity.js` detectors: high-sodium week + a protein-short × sodium-high cross-signal. **Potassium** is surfaced as *guidance* here, not a tracked metric (its data is too sparse to total honestly): the high-sodium-week insight appends a few potassium-rich whole foods (`POTASSIUM_RICH`) because potassium is the physiological counterweight to sodium for BP.

**Food advice is data, and tested (Dec 2026).** The high-sodium card once recommended cottage cheese (700-900 mg a cup): a sentence nobody had checked. Any food the app names as advice now lives in a list with its sodium (`LOW_SODIUM_PROTEINS`, `POTASSIUM_RICH` in `opportunity.js`) from USDA for the portion and preparation named, and `tests/advice.test.js` fails if one is salty. The lower-sodium swap (`SODIUM_SWAPS` in `api.js`) is a short hand-written list: same kind of food, ≤140 mg, at most half the sodium; anything unlisted or mixed gets no suggestion. **Never add a food tip or health number without a source and a test.**

**Macro hierarchy: headline the health-movers, demote carbs & fat.**
The Daily grid headlines the macros that move Eric's health: the calorie ring + a 2+2 grid — BUILD TOWARD (Protein, Fiber) over KEEP UNDER (Sugar, Sodium). Carbs & fat are demoted to a quiet footer (`renderMacroFooter` / `getMacroFooterStatus` / `MACRO_FOOTER_THRESHOLD` in `ui.js`): a muted "Carbs Xg · Fat Yg — in range" line that taps to expand their full cards, and escalates to an amber alert (sodium-note style) when either exceeds goal × 1.1. They're demoted, not dropped — still logged, summed, and goal-editable. **Fiber** is now tracked end-to-end (mirrors sodium): `fiber` field parsed from OFF (`fiber_100g`) + USDA (nutrient **id** 1079 — `NUTRIENT_MAP` keys on `nutrient.id`, not number), `fiberGoal` default 30, ~292 `COMMON_FOODS` backfilled (explicit 0 for meat/dairy/oil/drinks; genuinely-unknown left `null` with the "~" incomplete hint). Fiber is build-toward, so exceeding its goal isn't flagged red (`overIsFine` option on `renderMacroCard`; Protein also uses it).

**Saturated fat drives the footer's fat alert.** `saturatedFat` is tracked like sodium/fiber (OFF `saturated-fat_*`, USDA id 1258, `satFatGoal` default 20g "keep under", ~329 `COMMON_FOODS` backfilled, unknown left null). The carbs/fat footer still shows total carbs/fat as the glanceable numbers, but the "fat running high" escalation keys off **saturated** fat vs `satFatGoal × 1.1` (the BP/heart-relevant signal), carbs off `carbGoal × 1.1`. Because known sat fat is a lower bound, an alert still fires on known data even when some logged foods have unknown sat fat (never fakes "fine" on incomplete data). The expanded footer shows Carbs, Fat, and a keep-under Saturated-fat card.

**Bloom-at-goal.** A subtle green bloom (`.macro-card--bloom`, `--good-rgb` glow) eases onto a BUILD TOWARD card when it reaches its goal — Protein or Fiber only. Keep-under cards (sugar, sodium, sat fat) and the carbs/fat footer cards never bloom (`bloom: false`). A finish-line reward, not a continuous meter.

**Saved meals expand into individual foods.**
A saved meal (e.g. "Oatmeal+") is a template stored inside My Foods (`mt_myfoods`) as `{ kind: 'meal', name, mealType, items: [food snapshots] }`, so it syncs through the existing `pushMyFoods` array with no new Firestore path. Items keep their logged servings and only the nutrients they actually had (never adds a 0). Created from a Daily meal card with 2+ foods ("Save as meal"); re-added from a "saved meals" section at the top of the add sheet (filtered to that meal type) or from search (saved meals rank first). Re-adding opens a checklist so a day's skipped item can be unchecked, then adds each item as a **separate day food** (fresh ids) — so totals, insights, recents and favorites need no changes. **Names are unique across My Foods** (custom foods *and* saved meals, case-insensitive, via `store.findMyFoodByName`): saving a meal under a taken name shows a Replace it / Rename prompt; manual-add "Save to My Foods" warns on the first Add tap and replaces on the second; the food-details "Save to My Foods" still replaces a same-name custom food (that's its purpose) but refuses to clobber a saved meal. Search results tag saved meals with a **"My Meal"** pill — the same `.my-food-badge` (accent-colored) as "My Food" — and show their macros plus a `+`. **Every `getMyFoods()` consumer must ignore `kind: 'meal'` entries** (`searchMyFoods` filters them; food-details "Save to My Foods" lookup skips them) — a meal must never reach the serving picker as a single food. Helpers in `store.js`: `saveMealTemplate`, `getSavedMeals`, `searchSavedMeals`, `deleteSavedMeal`, `getMealTemplateTotals`, `mealTemplateToFoods`.

**Usage instrumentation is opt-in; the error log is always on.**
`js/usage.js`: `track(type, props)` records events only when `goals.usageEnabled` is true (the "Record how I use the app" switch in Goals, default **off**, syncs with goals). Events `{ t, type, v, ...props }` buffer per local day in `mt_usage_<date>` and flush to `users/{uid}/usage/<date>_<deviceId>` (per-device docs so phone + laptop never clobber). `v` = the deployed build SHA (read from the SW cache name). When enabled, every logged food also gets `addedAt` + `via` (search / recent / favorite / saved-meal / scan / manual / multi-add) through the single `logFoodToDay` funnel in `app.js`. Instrumented: sessions, tabs, date nav, carousel slide, footer toggle, add-sheet opens, food adds, search pick/abandon, saved meals, scanner outcomes, favorites, recent dismissals, edits/removals, goal changes (field names only, never values). **Gesture signals** (`js/gestures.js`, same opt-in): section dwell/returns, dead scrolls (vertical drag, nothing scrolled; edge top/bottom/none) and dead taps (tap on a non-interactive element) accumulate in memory and go out as ONE `gestures` event per session (on hide or when the toggle goes off). Regions are named with `data-usage-section`, notable non-interactive elements with `data-usage-el`, sheet screens via `setModalSurface()`; `ui.el()` marks any element given an `on*` handler `data-tappable` (elements wired with a bare `addEventListener` must set it by hand). Styling alone (`cursor: pointer`) deliberately does **not** count as interactive — phones have no cursor, so a pointer-styled element with no handler (streak pill, carousel dots) is a genuine "looks tappable, does nothing" dead tap. Section/element names only — never pixels or text. `js/errorlog.js` is **always on and carries no personal data**: global errors + explicit `logError(context, err)` (Firebase push failures, USDA/Open Food Facts failures, scanner errors), scrubbed of query strings/emails, deduped with a `count`, 50-entry ring buffer → `users/{uid}/errors/<deviceId>`. Any new add path must go through `logFoodToDay`; any new failure path should call `logError`. The July visibility probe (`initVisibilityLog`/`pushDiag`) is retired — only its `data/diag` → `mt_vis_log_cloud` pull remains until that history is analyzed.

**AI food lookup goes through our own Cloud Function, never the client.**
When search doesn't find a food (or from the camera button), the app calls `aiFoodLookup` (Cloud Function, us-central1) with the user's Firebase ID token; the function verifies it, enforces a per-user daily cap (40, `aiQuota/{uid}` — a **top-level, server-only** collection, because the rules let a user write anything under `users/{uid}`, so a quota there could be reset from the browser; it also accumulates token/search usage for cost visibility), and calls the Claude API with the key from Secret Manager (`ANTHROPIC_API_KEY` — never in the client, never in git). Model **`claude-sonnet-5-5`** (owner's choice; effort `medium`; thinking left at its default — `{type:"disabled"}` 400s on this model), with the `web_search_20260209` server tool for text lookups and server-side refusal fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`). Results come back through a **strict `report_nutrition` tool** with `tool_choice: auto` — not `output_config.format` (incompatible with web-search citations), and forced `tool_choice` 400s on Sonnet 5.5; a missing call gets one retry. `pause_turn` is continued append-only; after a mid-output fallback, only the pre-boundary internal blocks are omitted per the docs (`echoableContent`). Pure logic + prompt live in `functions/lib/ai-lookup.js` (tested by `tests/ai-lookup.test.js`). Photos are resized client-side (1280px JPEG) and can carry an optional user note (`hint`), which the prompt treats as more reliable than the picture (stews, soups). **Shared answer cache + fill (Dec 2026):** every successful *text* answer is saved in `aiCache/{normalized query}` (fill answers in `aiFillCache`), shared across all accounts, holding only food names + nutrients (never a uid), 180-day TTL, written/read only by the function via Admin SDK — so the per-user security rules are unchanged. A repeat lookup returns the saved answer instantly and skips the quota; the review sheet says "Saved answer from <date> · Look it up again" (`fresh: true` re-asks and overwrites). Mode `cached` (free, no AI) prefix-searches saved answers by typed words and by food name; the add sheet shows them as results with the AI pill ("saved answer") and they still open the review sheet. Mode `fill` asks for only the unknown sodium/fiber/sat fat/added sugar of a database food for its own serving (values scaled if the AI reports a different portion; unknown stays null); the serving picker offers it as one quiet "Sodium and fiber unknown · Fill in with AI" line — only when sodium, fiber or sat fat is missing (added sugar alone isn't worth a line) — and the logged food carries `aiFilled: [...]` + `aiFillConfidence`. Photos are never cached. **Nothing is ever auto-added:** results open a review sheet with editable fields (blank = unknown, never 0), an "AI" pill, confidence and source; foods are tagged `source:'ai'` with `aiConfidence`/`aiSource` and logged via `logFoodToDay` (`via: 'ai-lookup' | 'ai-photo'`). Client: `js/ai-lookup.js`.

**Sync never overwrites an unconfirmed local change.**
Every `fb.push*` marks its key dirty in `mt_dirty` (`day:<date>`, `weight`, `goals`, `profile`, `favorites`, `myfoods`) and clears the mark only when the server confirms that exact write (token-matched). `store.saveDay` stamps `updatedAt` on every local change. On pull, `store.mergeCloudDays` (one write for all days) keeps a dirty local day unless the cloud copy is newer, dirty singleton docs are not replaced, and everything still dirty is re-pushed. So an edit made offline, or just before iOS kills the PWA, survives the next launch. Cloud days must come in through `mergeCloudDays`, never `saveDay` (which would stamp them as local edits). Wellness is not covered (it's written server-side). Tests: `tests/sync.test.js`.

**Days are one cached blob.** `mt_days` is parsed once and reused while the stored string is unchanged; `getDay` returns a copy. A failed localStorage write (quota) is reported through `store.setStorageErrorHandler` (toast + error log), never swallowed.

**Per-serving values may be fractions — round at display.** Editing a logged food stores total ÷ servings, so any list that prints macros uses `ui.formatMacroLine`.

**Daily is compact; the weekly view lives on Trends (Nov 2026).**
Three tabs: **Daily · Trends · You** (`currentView` = `daily | trends | goals`; "You" is the old Goals view), plus a persistent **Log** button (`#btn-log`, `.log-fab`) beside the nav that opens the add sheet on the time-of-day meal (`mealForNow`) with a meal switcher. Daily's hero is one short card (`ui.renderDailySummary`): calorie ring beside the four headline macros as lines (`.macro-card--line` — same classes/colour rules as the cards, each keeps value / goal / bar; bloom turns the bar and number green), carbs/fat footer under it. There is **no carousel** any more. Day arrows (`#btn-prev` / `#btn-next`) are static buttons in the header, hidden off Daily. Water + Scan sit in a quiet row under the meals. Trends (`renderTrends`) = opportunity statement → compared-with-usual card → weight (weigh-in, projection, stats, chart) → 7-day bars for protein / fiber / sodium (`ui.getWeekBars` / `renderWeekBars`; an unlogged day is an empty stub, sodium under goal on incomplete data is "unknown" not green) → weigh-in log. It always covers the week ending today. The lesson from the Sep revert still holds and is why this layout exists: macro progress + fast logging stay above the fold.

**"Compared with your usual" card (Trends, Dec 2026).** Two halves: *Today so far* vs the 7 days before it, and *Last 7 days* vs the 3 weeks before. Maths in `js/compare.js` (pure except `buildCompareContext`; `tests/compare.test.js`), drawn by `ui.renderCompareCard`. **One rule keeps it readable: the picture and its colour are the TARGET, the words on the right ("14 more" / "Similar") are the user's own USUAL** — never mix them. Green = met, amber = past a limit, grey = not there yet (short on protein/fiber is grey, never amber; nothing is red). "Last 7 days" ends **yesterday** in both halves. Today is matched by **meal, not clock** (older foods have no `eatenAt`, newer ones store the logging time): before dinner, only the meals logged today against the same meals on past days (needs 3); after dinner, whole day vs whole days. A day counts once 2 meals are logged, a week needs 4 such days (10 readings for GDM's "In range"). Days with unknown sodium/fiber are left out of that nutrient's average; an incomplete today says "Incomplete". Under 10% is "Similar". Standard: calories (met within 5%), protein, fiber, sodium. Nursing: calories as a floor, protein, water (by week only — it has no meal). GDM: readings in range, carbs, protein, fiber — **carbs have no daily target on purpose** (budgets are per meal; a daily cap could push toward eating too few), and readings get no target line. Added sugar is left out because an unknown value is summed as 0 with no "incomplete" flag.

**Nursing mode is a per-account mode, not a fork (Nov 2026).**
`goals.nursing` (the "Nursing" Off/On switch at the top of You; syncs with goals) re-reads the app for a breastfeeding user — built as a mode because the `gdm-tracker` fork stopped receiving fixes. With it on: **`goals.calories` is a FLOOR, not a ceiling** — the ring reads "at least N", stays green past it (`ui.getRingColorClass(..., { floor })`), and only running short is ever flagged (`ui.getFloorNote`: quiet until 5pm, then "N to go before your floor"; `detectUnderFloor` on Trends). Headline lines become BUILD TOWARD Protein · Fiber · **Water** (with a `+`; `goals.waterGoal`, default 12 cups) / KEEP UNDER **Caffeine** (`goals.caffeineGoal`, default 300 mg); sugar and sodium join carbs/fat in the footer (still escalate at >110%). Turning it on sets the floor to TDEE + `NURSING_EXTRA_KCAL` (400; or current + 400 with no profile) and protein 150 → 90, stashing the old numbers in `goals.preNursing` so Off restores them. `getSuggestedGoals` never returns a deficit in nursing mode. **No weight-loss framing:** the Weight Goal section, projection, goal line and up/down colouring are hidden; weigh-ins remain a plain log below the bars. Trends bars are Calories / Protein / Water, and `rankOpportunities` uses `NURSING_DETECTORS` (no calories-over). **Caffeine** is a food field (mg): ~28 `COMMON_FOODS` backfilled, USDA id 1057, OFF `caffeine_*` (grams → mg); a missing value counts as none *unless* the name looks caffeinated (`store.likelyHasCaffeine`), which marks the total incomplete ("~") — never guessed. The edit sheet and manual form show a caffeine field only in nursing mode; AI lookup does not return caffeine. **Calcium / iodine / choline / DHA are guidance, not totals** (`ui.NURSING_FOODS` card on Trends) — same reasoning as potassium. All targets are general starting points; the You page tells her to use her provider's number. No medical claims. Tests: `tests/nursing.test.js`.

**GDM mode: blood sugar ↔ the foods before it (Dec 2026).**
The third mode (You → Mode: Standard · GDM · Nursing; `goals.gdm`, mutually exclusive with nursing, syncs with goals) for gestational diabetes — built in-app because the `gdm-tracker` fork stopped receiving fixes. **Readings** `{ id, value, type, ts, note }` (type fasting / breakfast / lunch / dinner / snack) live in `mt_glucose` and sync to `users/{uid}/data/glucose` (dirty key `glucose`) — the same doc (and Firebase project) the fork wrote, so readings logged there come back on sign-in. **Every logged food now gets `eatenAt`** in `logFoodToDay` (now, when logging today; a meal photo's EXIF capture time when it's that day; never carried over from a recent/favorite). **Learning** (`js/glucose.js`, pure, `tests/glucose.test.js`): an after-meal reading pairs with that day's meal of the same type if it's 20 min – 4 h after `eatenAt` (foods without a time fall back to same day + meal; one reading per meal, the first at her test time). **Only an on-time reading counts toward a food** (`ON_TIME`: 45–90 min for a 1-hour test, 105–150 for 2-hour; no meal time = not counted), because a late reading is lower on its own and made foods look safe. It's credited to the meal's **main carb source plus any food with ≥ half its carbs** — a side never borrows the verdict of what it was eaten with. A food needs **4 credited meals** and ≥ 75% agreement to be "runs high" / "keeps you in range"; otherwise "still learning" or "mixed" (no claim). **Safety rules (Dec 2026, need a GDM dietitian's sign-off before launch):** in range = 70 up to (not including) the target, so a low reading is never shown as good; under 70, under 54 and 200+ show a "contact your care team" card (`glucose.guidanceFor`) in the reading sheet and on Daily; a food followed by even one low is never called in range; GDM mode never suggests a calorie deficit (`getSuggestedGoals`), switching to it lifts a leftover one (`store.goalsForMode`, stashed in `preGdm`), and Trends drops calories-over. GDM opportunity cards name no foods (`GDM_SUBS`: the usual tips suggest potatoes, beans and oats), the day's carbs are never flagged as too many or called in range, the untouched 150 g protein default becomes 90, and a suggested carb goal never goes under the 175 g/day pregnancy minimum. **Every reading that is coloured or counted goes through `glucose.timeReading` first:** off her test time it can still be low or high, but never "in range" — it shows in plain ink with how long after eating, and a normal number there is left out of the in-range share (a late high or low still counts against it, or the share would flatter her). The after-meal average is on-time tests only. With no meal time to go by it is taken as an on-schedule test. A low at any time blocks "in range" for a food. The report lists every reading, `*` = not at the test time. The app **reports patterns and never tells her what to eat**: no "swap to" button, no "works for you". **UI** (`js/gdm-ui.js`): Daily blood-sugar strip + "+ Reading" sheet (live target verdict, the meal it pairs with and each food's carb share, or "What did you have for…?" with photo/search); meal cards show carbs vs a **per-meal budget** (`carbsBreakfast/Lunch/Dinner`, `carbsSnack` = all snacks together; **no default** — the old 30/30/30/15 added up to 105 g, under the pregnancy minimum; a note on Daily and You says to ask the care team, and the old set without `carbsEntered` reads as not set) and the reading after; the serving picker shows a sodium-note-style card for a "has run high" food, with a second pattern from her own history beside it (`findComparison`, no button), or a quiet "still learning" line; Trends leads with "biggest spike", then 14-day stats, "Your foods & blood sugar", readings log, plain weigh-ins. **Care-team export**: a printable letter page (Print → Save as PDF) over 7/14/28 days — summary, patterns, every meal with foods/carbs/reading — plus CSV. Targets (fasting 95, after meals 140 at 1 h / 120 at 2 h) are editable starting points; copy says to use her care team's numbers; "from your own log, not medical advice". Weight-loss framing hidden as in nursing. Calorie ring unchanged.

**UI/UX guiding principle: breathe freely.**
Favor whitespace and reduce competing elements. When in doubt, remove chrome rather than add toggles. Examples: "Today" hides when on today; date drops the year in the header; whole empty meal cards are tappable instead of relying on the small "+ Add" button alone; tap targets ≥44pt for one-handed use.

## Security

**Firestore security rules** (project: `meal-tracker-f3bea`):
- All reads/writes must be scoped to `users/{userId}` where `request.auth.uid == userId`
- Unauthenticated requests are denied at the top level
- The rules live in `firestore.rules`. `node tools/check-rules.mjs` evaluates them on Google's engine (one signed-in user vs another's data, signed out, server-only collections); run it before `firebase deploy --only firestore:rules`

**Other protections (Dec 2026):**
- AI spend: 40 lookups per user and 300 across all accounts per day (`aiUsage/{date}`); a failure that used tokens is not refunded
- Account deletion: Profile sheet → Delete account → fresh Google sign-in → `deleteAccount` function erases data, then the sign-in
- One device, two accounts: `store.claimLocalData(uid)` runs before the first pull and erases another account's local data. Any new `localStorage` key must start with `mt_` so wipes catch it
- Alerts, deploy commands and the monthly package check: `functions/README.md`. The breach plan is private, in Eric's iCloud `Business Formation` folder (this repo is public)

**Rollback strategy:**
- No automated rollback. To roll back, **revert the bad commit on `main` and push** (preferred — CI redeploys). The workflow also has a manual **Actions → "Test and Deploy" → Run workflow** button (`workflow_dispatch`) that redeploys the current `main`. Acceptable for a small personal PWA.

## Deploy pipeline

**SW cache versioning** is automated: the CI deploy step replaces `meal-tracker-vN` in `sw.js` with `meal-tracker-<git-short-sha>` before upload. No manual version bumps needed.

**Docs/CI-only pushes don't redeploy.** Tests run on every push, but the deploy job first diffs the push and only redeploys if a shipped file changed (`js/`, `css/`, `icons/`, `index.html`, `manifest.json`, `sw.js`). Otherwise users would get a new SW cache key and a pointless Reload banner.

**SW precache must list every module.** `sw.js` `ASSETS` names every file in `js/` (plus shell files). A module missing there can leave the app blank offline right after an update; a path that 404s makes the SW install fail so users silently stop getting updates. `tests/sw-precache.test.js` enforces both — add new modules to `ASSETS`. The install step requests each file with `cache: 'reload'`: GitHub Pages sends `max-age=600`, so without it two releases within 10 minutes could store the old files under the new version until the next release.

**Deploy artifacts** are filtered: only `js/`, `css/`, `icons/`, `index.html`, `manifest.json`, and `sw.js` are deployed. `.git/`, `.claude/`, `.md` files, and `tests/` are excluded.

## Dev conventions
- No build step — edit files directly, push to deploy
- SW cache version is auto-generated from git SHA in CI (no manual bumps needed)
- Keep `COMMON_FOODS` entries with `source: 'common'` and a descriptive `tags` string for search matching
- Calorie/macro values should match USDA or common label data (per natural serving)

---

## AI session routing

This project uses **Haiku as the default model** for all sessions (set in `.claude/settings.json`). Haiku handles planning, backlog grooming, and lightweight tasks. For heavier work, Haiku spawns a subagent.

### When to stay on Haiku
- Discussing features, tradeoffs, or architecture
- Updating this file (backlog, decisions)
- Small, self-contained edits (1–5 lines, config changes, copy tweaks)
- Answering questions about the codebase

### When to spawn a Sonnet agent
- Implementing a new feature end-to-end
- Debugging a non-obvious bug
- Writing or restructuring a significant block of code
- Any change touching 3+ files

### When to spawn an Opus agent
- Genuinely hard problems with no clear solution
- Major architectural changes (e.g. migrating data model, replacing a core module)

### How to hand off to a subagent
Haiku should write a tight, self-contained prompt that includes:
1. What files are relevant (read them first if needed)
2. Exactly what to build/fix
3. Any constraints (don't change X, keep Y pattern)
4. Whether to commit and push when done

---

## Testing Strategy

### Pre-Commit: Local Validation (Before Any Commit)

**Syntax & Imports**
- [ ] No console errors when loading locally
- [ ] All new imports resolve (check console for 404s)
- [ ] Service worker loads without errors
- [ ] No unused imports or variables (check console/devtools)

**Critical Paths**
- [ ] Main feature works end-to-end
- [ ] Existing features still work (smoke test)
- [ ] If touching SW: verify cache version is bumped

**Code Quality**
- [ ] No hardcoded test values left in code
- [ ] No console.log() spam (remove debug logs before commit)
- [ ] Commit message is clear and references what changed

### Pre-Deploy: Browser Testing (Before Push to Main)

Run through these checks in the live preview server or on deployed staging:

**App Shell**
- [ ] App loads without errors (cold start, private mode)
- [ ] All three nav tabs work (Daily, Trends, You) and the Log button opens the add sheet from each
- [ ] Date navigation works (header prev/next/today; arrows hidden on Trends and You)
- [ ] Theme switching works (light/dark/purple)

**Core User Flows**
- [ ] Add food to a meal
- [ ] Edit food quantity
- [ ] Remove food from a meal
- [ ] Star/unstar favorites
- [ ] Navigate between days

**Data Display**
- [ ] Calorie ring renders and updates
- [ ] Macro lines render beside the ring: BUILD TOWARD (Protein, Fiber) and KEEP UNDER (Sugar, Sodium)
- [ ] Carbs/fat footer shows, expands on tap (Carbs, Fat, Saturated fat), and escalates when out of range
- [ ] Protein/Fiber bloom when they reach goal (and nothing else does)
- [ ] Trends renders: opportunity card, compared-with-usual card (today / last 7 days), weight, 7-day bars (protein / fiber / sodium), weigh-in log
- [ ] GDM mode (You → Mode → GDM): blood-sugar strip + "+ Reading" on Daily; a reading of 55 shows the low-reading card, never "in range"; meal cards show carbs / budget and the reading after; Trends shows stats, foods card and export; the report prints
- [ ] Nursing mode (You → Mode → Nursing): ring reads "at least N" and stays green over goal; Water `+` and Caffeine lines show; Trends has no weight projection; switching Off restores the previous calorie and protein goals
- [ ] All text renders without overflow or truncation

**Service Worker & Updates**
- [ ] SW registers without errors (DevTools > Application > Service Workers)
- [ ] App works offline after first load
- [ ] If SW changed: cache version is auto-set by CI; confirm on the live site that the new SW installed (`navigator.serviceWorker` registration active, cache contains every `ASSETS` entry)
- [ ] Test update banner: deploy a dummy change, reload, check for "Update Available"

**Edge Cases**
- [ ] App works with no logged foods (empty state)
- [ ] App works with no user goals set
- [ ] Long food names don't break layout
- [ ] Numbers with decimals display correctly

### Post-Deploy: Live Site Verification (After Pushing to Main)

- [ ] Visit live URL, hard refresh (Cmd+Shift+R)
- [ ] Run pre-deploy checklist on production
- [ ] Check on mobile device (different screen size, touchscreen)
- [ ] If PWA: test PWA version (add to home screen, test offline)

### Critical Issue Patterns to Catch

**Recent bugs we missed:**
- Analytics.js syntax error (hidden characters, encoding issues) → Solution: Test all imports load correctly
- Service worker skipWaiting() bypass → Solution: Review SW event handlers before commit
- Added sugar bar not displaying → Solution: Test with foods that have new fields

**Red flags to investigate:**
- Blank white/black screen → Likely JS error, check console
- Missing UI elements → CSS not loaded or JS didn't render, check network tab
- Stale data after reload → Service worker caching issue
- Update banner never appears → SW update detection broken, check sw.js and app.js update listener

---

## Feature backlog

### Wellness expansion & layout experiments (Sep–Dec 2026)
- [x] **Wellness (movement + sleep) — built Sep 2026, shelved Nov, removed Dec 2026.** Data layer, manual CSV/JSON import, nightly Apple Health → iOS Shortcut → `syncWellness` steps sync, and sleep/steps opportunity detectors. Removed because the Health hookup never worked reliably and the endpoint wasn't safe for public users; recover from git history (last present before the Dec 2026 cleanup commit). The opportunity-statement engine (`js/opportunity.js`) stays, food-only.
- [~] **Layout rethink → opportunity-first home (Sep 2026) — REVERTED Sep 15 2026.** Shipped a Daily view where the opportunity statement owned the top and intake shrank to a bare macro micro-row, pushing logging below the fold. In practice this **regressed the macros display** (lost goal + progress per macro — the whole point for a macro tracker) and **dropped engagement** (logging buried). Reverted `a2b173c` to restore the meal-first home: the big calorie ring + 4-up macro cards (value/goal/progress) as the hero, Log/Scan/Water action row up front, opportunity kept as swipeable carousel slide 2, wellness strip below. Weight-tracker fixes + wellness backend/data kept. Lesson: for a macro tracker, macro progress + fast logging must stay above the fold; don't demote the core loop for a secondary insight.
- [~] **Smart logging suggestions (Sep 2026) — REVERTED Sep 15 2026 (rolled back with `a2b173c`).** `js/suggest.js` (currentMealSlot + getSmartSuggestions: usual-combo detection + frequency/recency ranking) and the home quick-log card were removed with the opportunity-first revert. The idea still has merit — revisit by wiring suggestions into the **add-food sheet** (not a home card that competes with the macro hero), and consider the "shore up my macros" gap-filler dinner suggestion Eric floated. `suggest.js` recoverable from git history (commit `a2b173c`).
- [x] **Weight tracker rework (bugs, not cosmetics).** EMA **trend line** (`getWeightSeries`, alpha 0.25) is now the primary signal; `getWeightProjection` uses a 21-day recent-window least-squares slope on the trend instead of the old 2-point all-time slope; `getWeightStats` 7-day change compares to the entry *nearest* 7 days ago (suppressed under ~4 days old) and reports trend-based current/change; chart draws faint raw dots + accent trend line + dashed goal line; stat date formatted. Weigh-in already inline. Done Sep 2026.

### Recently Completed (Dec 2026 — compared with your usual)
- [x] Trends card: today vs your last 7 days, and those 7 days vs the 3 weeks before, each against your targets, in all three modes
- [ ] **Deferred:** added sugar (needs an "incomplete" flag like sodium's first); once a snack is logged early in the day, "usual" includes past evening snacks too

### Recently Completed (Dec 2026 — dishes by their own names)
- [x] 66 dishes across 10 cuisines under their real names, with spelling variants and native scripts; accents and all alphabets work in search, My Foods, history and GDM learning; AI naming rule; editable name on the AI review sheet
- [ ] **Deferred:** next dishes (massaman, khao soi, mapo tofu, xiao long bao, char siu, katsu, onigiri, galbi, laksa, rendang, nasi goreng, birria, al pastor, ropa vieja, jerk chicken, feijoada, lomo saltado, egusi, kibbeh, schnitzel, carbonara); renaming a food already logged; the lower-sodium swap hint matches loosely for older foods too (lasagna → crab meat)

### Recently Completed (Dec 2026 — GDM mode)
- [x] Mode picker (Standard · GDM · Nursing); blood sugar readings + sync; per-meal carb budgets; food ↔ blood sugar learning with own-history swaps; care-team report + CSV; meal times from logging / photo EXIF
- [ ] **Deferred:** the AI review sheet (photo/text lookups) doesn't show the blood-sugar note yet; editing `eatenAt` on a logged food; a reading's note field isn't editable; no reminder to test N hours after a meal; App Store packaging (see memory)

### Recently Completed (Dec 2026 — cleanup)
- [x] AI quota moved to a server-only `aiQuota/{uid}`; `syncWellness` deleted
- [x] Pruned dead code: wellness feature, `analytics.js` / `ui-analytics.js`, unused helpers, ~50 unused CSS classes, stale April docs (PHASE2/3, ARCHITECTURE.md); README rewritten as a short pointer to this file

### Recently Completed (Dec 2026 — AI lookup × food database)
- [x] Search splits strong vs loose matches; AI lookup moves to the top when nothing matches strongly, loose online results fold behind one row
- [x] Shared AI answer cache — repeat lookups instant and free; saved answers appear in search as you type
- [x] "Fill in with AI" for database foods missing sodium / fiber / sat fat
- [ ] **Deferred:** fill from the edit sheet of an already-logged food; promote the most-looked-up cached foods into `COMMON_FOODS`; ~417 of the common foods have some unknown field, so the fill line shows often — revisit if it reads as clutter

### Recently Completed (Nov 2026 — nursing mode)
- [x] Nursing switch on You: calorie floor, water + caffeine lines, sugar/sodium demoted to the footer, nursing insights and nutrient food guidance on Trends, weight-loss framing hidden
- [x] Caffeine tracked as a food field (common foods, USDA, Open Food Facts); unknown on a caffeinated-sounding food shows "~", never a guess
- [ ] **Deferred:** AI lookup doesn't return caffeine; caffeine values are typical figures from memory (brewed drinks vary widely); the water chip under the meals stays in nursing mode because hold-to-decrement lives there; no feeding/pumping log; "which meal is the gap at" detail for the under-floor insight

### Recently Completed (Nov 2026 — sync safety, compact Daily, Trends)
- [x] Sync no longer overwrites unconfirmed local edits (dirty tracking + `updatedAt`); days blob cached; storage-full surfaced
- [x] Compact Daily hero, persistent Log button, Trends tab (replaces Weight), Goals tab renamed "You"
- [x] Add sheet: Log opens on the time-of-day meal with a switcher; manual form collapsed; macro lines rounded
- [x] Wellness UI shelved behind `WELLNESS_UI`
- [ ] **Deferred:** split `app.js` by sheet; make the SW path relative so it registers on localhost; move date helpers out of `ui.js`

### High priority
- [ ] **Rethink the shared AI cap before the App Store launch.** `GLOBAL_DAILY_CAP` (300 lookups/day across everyone) is a stopgap against runaway bills; Eric expects real usage to pass it fairly soon, and hitting it would switch AI off for paying users. Options to weigh: scale the cap with paying users, a budget in dollars instead of a count, separate limits for free/trial and paid accounts, App Check to keep out scripts. The 80% log warning is the early signal.
- [ ] **Open Food Facts text search is down (OFF-side, Oct 2026).** `world.openfoodfacts.org/cgi/search.pl` and `/api/v2/search` both return 503 with no CORS header, so the OFF half of phase-2 search returns nothing (local `COMMON_FOODS` + USDA still work; barcode lookup via `/api/v2/product` is fine). OFF's replacement, `search.openfoodfacts.org` (search-a-licious), returns data but sends no `Access-Control-Allow-Origin`, so the browser can't call it directly. Re-check periodically; if it stays down, options are a tiny proxy (the existing Cloud Function could host it) or dropping OFF text search.
- [ ] Calorie budget rollover option (unused calories carry forward)
- [ ] Meal copy — duplicate yesterday's meals to today with one tap
- [ ] Streak tracking — consecutive days logged
- [ ] Push notifications (reminders to log meals)

### Medium priority
- [ ] Custom meal types (user-defined beyond Breakfast/Lunch/Dinner/Snacks)
- [ ] Recipe builder — combine ingredients into a saved dish with calculated macros
- [ ] Water intake tracker
- [ ] Export data to CSV
- [ ] Barcode history — remember recently scanned barcodes

### Under Evaluation / someday
- [ ] **Restaurant-aware photo lookup (location → "At Chipotle?" chip).** When a food photo is taken, read location once (Geolocation, opt-in switch on You, off by default) → the `aiFoodLookup` function finds food places within ~75 m (start with OpenStreetMap/Overpass: free, no key; Google Places if coverage is thin) → the photo-note screen shows one confirm chip + 1–2 alternatives + "Not at a restaurant". Confirming fills the note (already treated as more reliable than the picture), so Claude goes to that restaurant's published nutrition first — barely any prompt change. **Never guess silently:** indoor GPS is 20–100 m off, food courts have many candidates, and takeout/leftovers are eaten elsewhere; the one tap also keeps the logging pause. Biggest win at chains (US chains with 20+ locations must publish nutrition); local spots still benefit from menu names identifying the dish. Cache answers per (restaurant, dish), never the location. **Privacy:** read only at photo time, sent once, never stored — not in the cache, usage log or error log. Later: offer "Near Chipotle — search its menu" when the add sheet opens. Discussed Dec 2026, not started; typing the restaurant in the photo note already gets most of the benefit today.
- [ ] **Photo-first UX pivot** — consolidate barcode scanning + plate image recognition into a single unified camera workflow. Trade-off: reduced friction for common meals vs. offline capability loss and accuracy dependency. See discussion in session notes.
- [ ] Social / friend leaderboard
- [ ] Apple Health / Google Fit integration — **weight sync only**, explicitly NOT calorie-burn import. Crediting exercise calories triggers the well-documented compensation effect (people overestimate burn 2–4x and the resulting "earned it" snack flips a deficit day into a surplus). The app is intentionally one-sided: precise about intake, silent about burn.
- [ ] Macro targets by meal type (not just daily totals)

### Recently Completed (Oct 2026 — AI food lookup)
- [x] "Look it up with AI" when search comes up short (prominent on zero results, quiet "Not finding it?" row otherwise) + a camera button for photo estimates with an optional note — via the `aiFoodLookup` Cloud Function (Claude Sonnet 5.5 + web search), mandatory review sheet, per-user daily cap
- [x] Removed the paused OpenAI photo analyzer (client-held key in localStorage) — superseded
- [ ] **Deferred:** multi-item photo results have no "Save to My Foods"

### Recently Completed (Oct 2026 — usage instrumentation + error log)
- [x] Opt-in usage recording (Goals → "Record how I use the app", off by default): sessions, how foods are added, search picks/abandons, feature taps; foods stamped with `addedAt` + `via`. Per-device daily docs under the user's own account.
- [x] Always-on, no-personal-data error log (global + Firebase push / API / scanner failures), deduped, synced per device
- [x] Retired the July visibility probe (collection stopped; history kept for analysis)
- [x] Gesture signals (same opt-in): section dwell/returns, dead scrolls, dead taps — one summary event per session; sections/elements named, never pixels or text
- [x] SW precache now covers every module (8 of 14 were missing) + a test that enforces it
- [ ] **Next:** analyze the existing July–Oct visibility history + food logs; after a few weeks of opted-in usage data, review it for UI changes; then remove the `data/diag` pull
- [ ] **Open question:** the Firebase SDK is a static cross-origin import (gstatic) the SW doesn't cache, so an offline cold start depends on the browser HTTP cache keeping it

### Recently Completed (Oct 2026 — saved meals + PCC hot bar)
- [x] Saved meals — "Save as meal" on any meal card with 2+ foods; re-add from the top of the add sheet or search, uncheck what you skipped today, and the items land as separate foods. Stored in My Foods (syncs via Firebase).
- [x] No duplicate names in My Foods — saving a meal or custom food under a taken name asks to replace it (or rename); saved meals get a "My Meal" pill matching "My Food", plus macros and a `+` in results
- [x] PCC Community Markets hot bar / deli: 43 items in a `// ── PCC Hot Bar ──` section of `COMMON_FOODS`, from PCC's own panels (via search-engine caches — PCC retired its online deli database). ¼ lb servings to match PCC labels.
- [ ] **Deferred:** removing a saved meal has no confirm/undo (a mis-tap loses it); no way to rename a saved meal besides re-saving; saving a combo straight from the add sheet's multi-select bar; suggesting "save this as a meal?" when the same combo is logged repeatedly (the reverted `suggest.js` had usual-combo detection)

### Recently Completed (Oct 2026 — glow, sat fat, fiber insight)
- [x] Bloom-at-goal glow — subtle green bloom on Protein/Fiber when they hit goal; build-toward only, never on keep-under or footer cards
- [x] Saturated fat tracked end-to-end (OFF `saturated-fat_*` + USDA id 1258, `satFatGoal` 20g, manual/edit/Goals inputs, ~329 `COMMON_FOODS` backfilled; unknown = null). The carbs/fat footer's "fat running high" alert now keys off saturated fat; expanded footer gains a Saturated-fat card
- [x] Fiber opportunity detector (`detectLowFiberWeek`) — calm nudge when fiber is under goal 4+ of the last 7 days
- [ ] **Deferred:** values for a few composite sweets left unknown (cheesecake/brownies/donuts); some sat-fat values are fat×ratio-derived (marked in the build report) — fine to refine later

### Recently Completed (Oct 2026 — macro hierarchy + fiber)
- [x] Daily grid → 2+2 headline: BUILD TOWARD (Protein · Fiber) / KEEP UNDER (Sugar · Sodium), calorie ring still the hero
- [x] Carbs & fat demoted to a quiet footer that taps to expand full cards and escalates to an amber alert at >110% of goal (still logged, summed, and goal-editable)
- [x] Fiber tracked end-to-end — `fiber` field, OFF/USDA parse (nutrient id 1079), `fiberGoal` default 30, manual-form + edit inputs, ~292 `COMMON_FOODS` backfilled (unknown = null, never faked to 0). Values are USDA-from-memory — spot-checked and sound, not live-verified.
- [x] Fixed edit-modal bug: unknown sodium no longer shows/saves as a fake 0 (blank now stays unknown, mirroring fiber)
- [x] ~~Deferred: fiber detector; saturated fat~~ — both shipped in the next round (see "glow, sat fat, fiber insight")

### Recently Completed (Oct 2026 — bug fixes)
- [x] **Barcode scanner "Load failed" fixed.** Root cause was NOT the camera/polyfill — `OFF_BASE` pointed at the Open Food Facts **staging** server `world.openfoodfacts.net`, which is now 502ing (no CORS), so the barcode lookup fetch failed at the network layer ("Load failed" in Safari). Switched to production `world.openfoodfacts.org` (HTTP 200, `access-control-allow-origin: *`). Same base feeds OFF **search**, so phase-2 search was silently broken too (masked by the local `COMMON_FOODS` fallback) — also fixed. The earlier scanner diagnostic change (surfacing detect/lookup errors instead of swallowing them) is what revealed the true cause.
- [x] Daily nav arrows no longer overlap Protein/Fat — pinned `.daily-summary__nav` to the ring center (80px) instead of the taller card's top:50% (a 3+2-grid regression).

### Recently Completed (Sep 2026 — sodium / blood-pressure awareness)
- [x] Sodium tracking end-to-end: `sodium` field across the food schema, parsed from OFF + USDA; `sodiumGoal` (default 2300 mg, 1500 mg BP preset in Goals); ~318 `COMMON_FOODS` backfilled from real label/USDA values (unknowns left `null`, never faked to 0)
- [x] Daily grid regrouped **3+2** — Protein/Carbs/Fat ("build toward") + Sugar/Sodium ("keep under", inverse-colored); sugar kept its full value/goal/bar *(superseded Oct 2026 by the 2+2 headline)*
- [x] At-log salty flag in the serving picker (≥460 mg or ≥20% of remaining budget) with a protein-aware lower-sodium swap
- [x] Two opportunity detectors — high-sodium week + protein-short × sodium-high cross-signal (top-tier ranking)
- [x] Manual add-food form gained Sugar (g) + Sodium (mg) fields (sodium left blank = unknown, not 0)
- [x] Softened the high-sodium insight copy — dropped the bolted-on "not a medical claim" disclaimer, kept the DASH framing (which is inherently non-clinical)
- [x] Potassium handled as **guidance, not a tracked metric** (Oct 2026) — its data coverage (esp. packaged/restaurant) is too sparse to total honestly, and a tracked total/ratio would mislead. Instead `detectHighSodiumWeek` pairs the sodium warning with a few genuinely potassium-rich whole foods (`POTASSIUM_RICH` in `opportunity.js`, reliable USDA mg). No new card; teaches the Na↔K mechanism at the moment sodium is high.
- [ ] **Deferred:** full DASH-pattern score

### Recently Completed (Jun 2026 — add-food modal UX, also applied to gdm-tracker)
- [x] Search results no longer hide under the sticky search row — scroll moved from `renderResults` (re-fired on phase-2 API append, yanking the view) to once per query in `doSearch`; `.search-results` got `scroll-margin-top: 64px` to clear the sticky row
- [x] iOS focus auto-zoom fixed — all modal/Goals form inputs bumped to 16px (below that iOS Safari zooms on focus and the PWA stays zoomed), element-level `max(16px, 1em)` guard for unstyled inputs, `maximum-scale=1` in the viewport meta (suppresses auto-zoom only; user pinch still works on iOS ≥10)
- [x] Search dedup normalized — `normalizeFoodKey` in api.js (lowercase, NFKD accent-strip, collapse punctuation/whitespace) used for every dedup `seen` key in api.js + app.js, so "Coca-Cola" / "coca cola " / OFF names with trailing spaces merge; store.js blocklist matching intentionally untouched (exact lowercase, consistent with stored data)

### Recently Completed (Phase 6, May 2026 — Pulse visual refresh)
- [x] Full CSS rewrite to Pulse design system — OLED-first tokens (`--bg`, `--surface`, `--accent`, `--ink-*`), glass pill bottom nav, radial glow on daily summary card
- [x] Geist font family (Geist + Geist Mono) via Google Fonts CDN
- [x] Inline SVG sprite in `index.html` — all icons via `<use href="#i-name"/>`, no external icon library
- [x] `js/pulse-theme.js` — before-paint IIFE for theme/accent; `window.Pulse.applyTheme()`, `applyAccent()`, `renderThemeToggle()`, `renderAccentPicker()`; 6 accent presets stored in `mt_accent`
- [x] Macro-card grid — calorie ring stays large, 4-up `.macro-card` grid (Protein/Carbs/Fat/Sugar) replaces 3 small macro rings + separate sugar bar; sugar card inverse coloring preserved
- [x] Action row — water chip | Scan | Log laid out in 3-column grid below hero carousel
- [x] Insight carousel slide — protein-hit 7-bar chart from last 7 days; fat trend note if 3+ over days
- [x] Meal section rails — `::before` left-border accent per meal type; "TAP TO COMPOSE" empty hint
- [x] Log button opens meal picker (2×2 grid) when no meal preselected; same for Scan
- [x] Profile sheet — accent swatch picker + theme 3-state toggle (Light/Dark/Auto) in bottom-sheet
- [x] Ring fill colors class-based (`.ring-fill--good|warn|over`) instead of inline stroke attributes
- [x] `manifest.json` updated — `theme_color: #C8FF3D`, `background_color: #000000`

### Recently Completed (Phase 5, Apr 2026 — UI/UX refresh)
- [x] Header refresh — drop year from date, "Today" replaces date when on today, hide Today button on today, prev/next bumped to 44pt tap targets, theme + auth collapsed into a single Profile bottom-sheet
- [x] Goals autosave — removed three Save buttons, save on blur with green border flash
- [x] Multi-add — checkbox column on recents/favorites with sticky "Add N to MealType" bar
- [x] Dismiss-with-X persistence — X on recents/favorites adds to `mt_hidden_recents` blocklist so the food doesn't reappear next day
- [x] Whole empty meal cards tappable (not just the small "+ Add" button)
- [x] Sticky search row no longer leaks results above it (modal padding restructure)

### Recently Completed (Phase 4, Q1 2026)
- [x] Recents-first modal UX — show meal-type filtered recent foods before search
- [x] "Show more" for recents — collapse to 5 items, expand with button click
- [x] Multi-add workflow — keep modal open after adding, enable quick meal logging
- [x] Analytics insights — pattern detection on macro/nutrient trends with conversational copy
- [x] Persian cuisine expansion — 8 traditional dishes (Ghormeh Sabzi, Fesenjan, Tahdig, etc.)
- [x] Modal scroll UX fix — navigate to results instead of jumping to top when typing
