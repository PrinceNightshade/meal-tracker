# Meal Tracker

A mindful-eating PWA: log meals by Breakfast / Lunch / Dinner / Snacks, track calories and the macros that move health (protein, fiber, sugar, sodium) against daily goals, and log weight over time. Nursing mode re-reads the app for a breastfeeding user. No ads, no backend of its own.

Live at **https://princenightshade.github.io/meal-tracker/**.

**Project guide:** [`CLAUDE.md`](CLAUDE.md) holds the design decisions, architecture notes and backlog. Read it before changing anything.

## Stack

- Vanilla JS (ES modules), no framework, no build step
- localStorage as the primary store; Firebase Auth (Google) + Firestore for sync
- Food search: built-in `COMMON_FOODS` + USDA FoodData Central + Open Food Facts
- AI food lookup through a Cloud Function (`functions/`, Claude API key in Secret Manager)
- Service worker for offline use; GitHub Pages hosting

## Run locally

```bash
npx serve -p 3000 .
```

Then open http://localhost:3000. (The service worker uses the `/meal-tracker` base path, so it doesn't register on localhost.)

## Test

```bash
npm test
```

Node's built-in `node:test`, no install needed. CI runs the tests on every push.

## Deploy

Push to `main`. CI runs the tests, then redeploys GitHub Pages only if a shipped file changed (`js/`, `css/`, `icons/`, `index.html`, `manifest.json`, `sw.js`), stamping the service-worker cache with the commit SHA. To roll back, revert the bad commit and push.

Cloud Functions deploy separately: `firebase deploy --only functions:aiFoodLookup` (see [`functions/README.md`](functions/README.md)).
