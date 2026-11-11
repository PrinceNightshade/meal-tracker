# Wellness auto-sync (Phase 3)

Nightly pipe: **Apple Health → iOS Shortcut → this Cloud Function → Firestore `users/{uid}/wellness/{date}` → the PWA**.

The function (`index.js`, `syncWellness`) takes a POST, checks a shared secret, and
merge-writes a wellness record. Merge means a steps-only push never wipes that
day's sleep.

---

## 1. Deploy the function (one time, on your Mac)

**Prereqs:** Node 20+, and the project on the **Blaze** plan (Cloud Functions
require it; this workload — one write a night — stays inside the always-free
tier, so real cost is ~$0). Upgrade at
Firebase Console → ⚙︎ → Usage and billing → Modify plan.

```bash
npm install -g firebase-tools          # Firebase CLI
firebase login                          # sign in as the project owner
cd functions && npm install && cd ..    # install function deps
```

Set the shared secret (generate a strong one first, e.g. `openssl rand -base64 32`):

```bash
firebase functions:secrets:set SYNC_SECRET
# paste the secret when prompted — SAVE IT, the Shortcut needs it too
```

Deploy:

```bash
firebase deploy --only functions
```

Copy the **function URL** from the output — it looks like
`https://us-central1-meal-tracker-f3bea.cloudfunctions.net/syncWellness`
(or a `…-uc.a.run.app` URL). You'll need it for the Shortcut.

## 2. Get your Sync ID

Open the app → sign in → **Goals → Wellness Data → copy the Sync ID**
(that's your Firebase user id).

## 3. Smoke-test before building the Shortcut

```bash
curl -X POST "<FUNCTION_URL>" \
  -H "X-Sync-Secret: <YOUR_SECRET>" \
  -H "Content-Type: application/json" \
  -d '{"uid":"<YOUR_SYNC_ID>","date":"2026-09-06","steps":8500,"sleepMinutes":420,"activeMinutes":45,"source":"applehealth"}'
```

Expect `{"ok":true,"date":"2026-09-06"}`. Reload the app (signed in) and that
day should appear in the wellness data.

---

## 4. Build the nightly iOS Shortcut (on your iPhone)

Shortcuts app → **Automation** tab → **＋** → **Time of Day** → 3:00 AM, Daily →
turn **Run Immediately** on (and "Notify When Run" off if you don't want a daily
banner). Then add these actions to the shortcut it creates:

1. **Date** → then **Format Date**: format the date as `yyyy-MM-dd`. First adjust
   it to *yesterday* (Date action → "Get dates" or subtract 1 day) so you sync a
   complete day. Call the result **SyncDate**.

2. **Find Health Samples** — Type **Steps**, Start Date = start of yesterday, End
   Date = end of yesterday. Then **Calculate Statistics** → **Sum** → **Steps**.

3. **Find Health Samples** — Type **Sleep Analysis** (Asleep) for yesterday →
   **Calculate Statistics** → **Total Duration**, then convert to minutes →
   **SleepMinutes**. (Sleep actions vary by iOS version; if it's fussy, skip it —
   the record is happy with just steps.)

4. *(optional)* **Find Health Samples** — **Active Energy** or intensity minutes →
   **ActiveMinutes**.

5. **Dictionary** — build the body:
   - `uid` → your Sync ID (paste the string)
   - `date` → **SyncDate**
   - `steps` → **Steps**
   - `sleepMinutes` → **SleepMinutes**
   - `activeMinutes` → **ActiveMinutes**
   - `source` → `applehealth`

6. **Get Contents of URL**:
   - URL: your **function URL**
   - Method: **POST**
   - Headers: `X-Sync-Secret` = your secret
   - Request Body: **JSON** → select the **Dictionary** from step 5

That's it. It fires nightly; if the phone is asleep it catches up next run, and
because it syncs *yesterday* it's never racing a partial day.

### Notes
- Numbers only for numeric fields — the function drops anything non-numeric.
- Workouts are optional/advanced: add a `workouts` array of
  `{type, durationMin, calories}` if you want them; otherwise omit.
- Security: the secret is the only gate. Keep it private. If it ever leaks, run
  `firebase functions:secrets:set SYNC_SECRET` with a new value and redeploy —
  a leaked secret could only write nuisance wellness data, never read anything.


---

# AI food lookup (`aiFoodLookup`)

"Look it up with AI" in the add-food sheet: type a food (or snap a photo, with an
optional note like "beef & veggie stew, about 1½ cups") and Claude finds the
nutrition, searching the web for branded and restaurant items. The app always shows
a review sheet first; nothing is logged without the user looking at it.

**Endpoint:** `POST https://us-central1-meal-tracker-f3bea.cloudfunctions.net/aiFoodLookup`

- **Auth:** `Authorization: Bearer <Firebase ID token>` (verified with the Admin SDK). 401 otherwise.
- **Body:** `{ "mode": "text", "query": "..." }` (2-200 chars) or
  `{ "mode": "photo", "image": "<base64>", "mediaType": "image/jpeg|png|webp", "hint": "optional note, max 200 chars" }`
  (decoded image up to ~5 MB; the app sends ~1280px JPEGs).
- **Response:** `{ "items": [{ name, brand, servingSize, servingUnit, calories, protein, carbs, fat, fiber, sodium, saturatedFat, addedSugars, confidence, source: {title,url}|null, note }], "model" }`.
  Unknown nutrients are `null`, never `0`. Errors: 400 bad input, 401 not signed in,
  422 the model declined, 429 daily limit, 502 model failure (message is always friendly; details only in function logs).
- **Quota:** 40 lookups per user per day (resets at midnight Pacific). State lives in
  `users/{uid}/data/aiQuota` as `{ date, count, inputTokens, outputTokens, webSearches }`,
  so you can see usage and rough cost per user. A failed lookup refunds its slot.
- **Model:** `claude-sonnet-5-5` with `output_config.effort: "medium"`, the `web_search_20260209`
  server tool (max 3 searches), server-side refusal fallback (`fallbacks: "default"`), and a strict
  `report_nutrition` tool whose input is the answer (we never execute it). Logic lives in
  `lib/ai-lookup.js` (unit-tested by `tests/ai-lookup.test.js`).

## One-time setup

You need an Anthropic API key (console.anthropic.com -> API keys).

```bash
cd functions && npm install && cd ..
firebase functions:secrets:set ANTHROPIC_API_KEY     # paste the key when prompted
firebase deploy --only functions:aiFoodLookup
```

Smoke test (get an ID token from a signed-in browser session: in the app's devtools console,
`await (await import('./js/firebase.js')).getIdToken()`):

```bash
curl -X POST "https://us-central1-meal-tracker-f3bea.cloudfunctions.net/aiFoodLookup" \
  -H "Authorization: Bearer <ID_TOKEN>" -H "Content-Type: application/json" \
  -d '{"mode":"text","query":"Trader Joe'"'"'s mandarin orange chicken"}'
```

Notes: needs the Blaze plan (already on). The API key is only ever read inside the function
(Secret Manager); it never reaches the browser. To rotate it, run `functions:secrets:set` again and redeploy.
