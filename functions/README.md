# Cloud Functions

Two endpoints: `aiFoodLookup` and `deleteAccount`. The old wellness auto-sync endpoint (`syncWellness`,
Apple Health → iOS Shortcut → Firestore) was **deleted Dec 2026**: wellness is shelved,
and its shared-secret auth let anyone holding the secret write any user's wellness data —
not safe once the app has public users. Its code and setup guide are in git history
(before the Dec 2026 removal commit) if wellness is ever revived; a revival needs per-user
auth, not a shared secret. The `SYNC_SECRET` secret may still exist in Secret Manager
and can be deleted.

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
  `aiQuota/{uid}` (top-level, server-only: the Firestore rules let a user write anything
  under `users/{uid}`, so a quota there could be reset from the browser) as
  `{ date, count, inputTokens, outputTokens, webSearches }`, so you can see usage and rough
  cost per user. Before Dec 2026 it lived at `users/{uid}/data/aiQuota`; those docs are stale. A failed lookup refunds its slot.
- **Model:** `claude-sonnet-5-5` with `output_config.effort: "medium"`, the `web_search_20260209`
  server tool (max 3 searches), server-side refusal fallback (`fallbacks: "default"`), and a strict
  `report_nutrition` tool whose input is the answer (we never execute it). Logic lives in
  `lib/ai-lookup.js` (unit-tested by `tests/ai-lookup.test.js`).

- **Shared cap:** 300 lookups a day across every account (`GLOBAL_DAILY_CAP`), counted in
  `aiUsage/{date}`, so many fake accounts can't run up the bill. A failed lookup is refunded only
  if it used no tokens.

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

---

# Account deletion (`deleteAccount`)

`POST { "confirm": "DELETE" }` with a Firebase ID token whose **sign-in** is under 5 minutes old
(the app re-prompts with Google). Erases `users/{uid}` and everything under it, `aiQuota/{uid}`, then
the sign-in itself. The uid comes only from the verified token. Logic in `lib/account.js`, tested by
`tests/account.test.js`. Another device that is still open keeps a valid token for up to an hour and
could re-upload an edit made in that window.

```bash
firebase deploy --only functions:aiFoodLookup,functions:deleteAccount
```

# Alerts (Google Cloud console, project `meal-tracker-f3bea`)

1. **Budget (on):** Billing → Budgets & caps. Monthly, emails billing admins at 50 / 90 / 100%.
   An alert does not stop spending. AI lookups are billed by Anthropic, where a monthly spend limit
   (a hard stop: lookups fail until it resets or is raised) and a warning email are set in the
   console under Spend limits. Raise the limit before raising `GLOBAL_DAILY_CAP`.
2. **Errors (on since 22 Dec 2026):** Monitoring → Alerting → Policies → "Meal Tracker: AI limit or
   failed account deletion". Emails at most once an hour when a log line matches:
   ```
   resource.type="cloud_run_revision"
   ("AI GLOBAL CAP" OR "ACCOUNT DELETION FAILED")
   ```

# Security checks

- `node tools/check-rules.mjs`: runs `firestore.rules` on Google's rules engine, including one
  signed-in user trying to reach another's data. Run it before publishing any rules change.
- `cd functions && npm audit --omit=dev`: known flaws in server packages. Check monthly.
