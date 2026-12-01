# Brújula API

The server of the loyalty program: accounts, cerezas, stamps, redemptions, the counter page and
the admin panel. TypeScript on Node 26, Fastify 5, Kysely over PostgreSQL 17. It imports the
program rules from `src/data/rules.ts` (the same file the browser uses) and the request and
response types from `src/contract/` (the same types the web client uses).

Plan and designs: `analisis/mvp-brujula/` (not committed). House rules: `AGENTS.md`.

## Run it locally

From the repository root, with Docker running:

```bash
docker compose up -d db                              # PostgreSQL 17 on 127.0.0.1:54329
cd api
npm install && cp -n .env.example .env               # first time only; local values, nothing secret
npm run migrate                                      # as the owner (MIGRATION_DATABASE_URL): migrations/NNNN_*.sql not run yet
npm run seed                                         # the local pilot (below); safe to repeat
npm run dev                                          # http://127.0.0.1:8787, reloads as you edit
```

In a second terminal, the app the browser opens (it sends `/api` to port 8787):

```bash
cd web && npm run dev                                # http://localhost:5173
```

Check the API: `curl http://127.0.0.1:8787/api/health/ready` answers
`{"status":"ok","database":"ok","schemaVersion":7,"apiVersion":1,"release":null}`. Schema version 7
is `migrations/0007_tiers.sql`; on an older database `npm run migrate` applies it
(until then `/api/health/ready` answers `503 unavailable`, naming the version it needs).

### Database roles (schema 3)

The API does not run as the owner of the tables (30-Nov review, S6): an owner can disable the
triggers that keep the books append-only. Two logins:

| Login | Who uses it | `api/.env` | May |
|---|---|---|---|
| `loyalty` (the Compose superuser; `loyalty_app` on AWS) | `npm run migrate` | `MIGRATION_DATABASE_URL` | everything: owns the tables |
| `loyalty_api`, a member of `loyalty_service` | `npm run dev`, `npm run seed`, the tests' app | `DATABASE_URL` | what 0003 grants: read and write the day's rows; never UPDATE, DELETE or TRUNCATE `cereza_ledger`, `consents`, `audit_log`, `policies`, `reward_values`; never ALTER a table |

A new Compose volume creates `loyalty_api` by itself (`api/db-init/01-roles.sql`, mounted as the
init folder). On a volume made before 1 December, run that file once (it is safe to repeat), then
migrate:

```bash
docker compose exec -T db psql -U loyalty -d loyalty -v ON_ERROR_STOP=1 < api/db-init/01-roles.sql
cd api && npm run migrate
```

and copy the new `DATABASE_URL` / `MIGRATION_DATABASE_URL` lines of `.env.example` into `api/.env`.
With the old `DATABASE_URL` (the owner) the API still starts locally and says so in a warning; in
production it refuses to start. The tests run the app as `loyalty_api_test`, another member of
`loyalty_service` (`test/helpers/db.ts`), so a grant 0003 forgot fails the test that needs it.

### What the seed leaves: a pilot you can use from the browser

| What | Value |
|---|---|
| Pilot stores | `calle-93` and `zona-g` (purchases are registered only at a pilot store) |
| Policy in force | version `dev-1` |
| Invite codes for `/signup` | `EQUIPO` (50 uses), `AMIGOS-93` (100 uses, home store Calle 93), `PRUEBA-1` (one use) |
| Admin, for `/admin` | username `admin`, password = the value of `SEED_ADMIN_PASSWORD` in `api/.env` |
| Store lead, for `/barra` | username `encargado` (both pilot stores: picks one after signing in), password = `SEED_LEAD_PASSWORD`, own cedula on file = `SEED_LEAD_CEDULA` |
| Cashier, for `/barra` | username `cajero` (Calle 93), password = `SEED_CASHIER_PASSWORD`, own cedula on file = `SEED_CASHIER_CEDULA` |
| Flags | the Monday defaults (`FLAG_DEFAULTS`): sign-up open with invite, earning and redeeming on, campaigns off, beans at the counter (`grain_at_counter`) off |

The three passwords are read from `api/.env` (`.env.example` ships local throwaway values for
them) and are never printed. The counter refuses a cashier or a lead without their own cedula on
file (schema 3), so the seed gives `encargado` and `cajero` the fake numbers of `SEED_LEAD_CEDULA`
and `SEED_CASHIER_CEDULA` (on an account that has none; do not sign a member up with them). An account that already exists is left alone; the last lines of
`npm run seed` say, per account, whether the password in `api/.env` still opens it. If one does
not (it was changed from the page, or `PASSWORD_PEPPER` or the `SEED_*` value changed after the
first seed): `npm run seed -- --reset-passwords` puts the three back. The seed refuses to run in
production, where the first admin comes from `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD`
and creates everybody else from the panel.

A first walk through it: sign up at `http://localhost:5173/signup` with a cedula and the code
`EQUIPO`; open the counter QR; in another browser profile sign in at `/barra` as `cajero`, type
the same cedula (or scan the QR), register order `36725-033-0118` for COP 50.000: 50 cerezas for
the ticket and 20 for the first stamp of the house, 170 with the welcome. Sign in as `encargado`
to mark the cedula as seen; then the member can hold a reward and the cashier hand it over, or
the cashier can redeem one at the till by reading the member's QR to redeem (one a day per
member), and `encargado` can void it the same day. `/admin` opens on the dashboard.
`test/journey.test.ts` is that same day, and the next morning, as a test.

`api/` installs, type-checks, tests and builds with its own `npm install` alone. (`web/` still
needs `npm install` at the repository root as well, for the Expo base tsconfig its build reads.)

If `npm run migrate` says `0001_init.sql was edited after it was applied`: migration 0001 was
still being corrected before its first deploy, and your local database has the earlier version.
Local data is disposable: `docker compose down -v && docker compose up -d db`, then migrate and
seed again. After the first deploy to AWS, 0001 is frozen and a change is a new file.

If `web/dist` exists the API also serves the built app on the same port; otherwise run
`npm run dev` in `web/` (port 5173) beside it.

## Schema 5: «Déjanos conocerte» (the taste quiz)

| Where | What |
|---|---|
| `migrations/0005_taste_quiz.sql` | `taste_answers` keyed by (member, question, answer): several answers to a multi-choice question; a check that every answer belongs to its question. |
| `src/contract/api.ts` | `TASTE_QUESTIONS` gains seven questions (the three of the first design stay accepted), `TASTE_QUIZ`, `TASTE_MULTI_CHOICE`, `TASTE_ALONE`, `TASTE_PICK_REASONS`, `HomePick.source`, `AdminCompositionResponse.tastes`. All additive. |
| `src/data/taste.ts` | The rules engine, pure and shared: `rankTastePicks(answers, slot, limit, items)` tags lines of the menu and ranks them, each pick with one reason key. |
| `src/domain/picks.ts` | `homePicks`: the only source of `GET /me/home` picks (flag `taste_questions` on, `personalisation` granted, answers on file); `source: "rules"`; the seam where a stored, validated list could come first. |
| `PUT /me/taste-answers` | One entry per answer; a one-answer question at most once, an answer at most once, «just_coffee» / «none» alone. `[]` erases. Withdrawing `personalisation` and an admin deletion erase them, as before. |
| `GET /admin/analytics/members` | `tastes`: counts and shares per answer, nothing under 5 members, a group of 1 to 4 is `null`. Never per person. |

## Schema 6: «¿Cómo estuvo?» and the AI layer (Claude)

The owner asked for recommendations that read what each member orders, looks at and finds, and
for the sentiment of what they say about their visits. Both run on the server with Claude
(`claude-opus-5-5`, official `@anthropic-ai/sdk`), and both fall back to the rules whenever the AI
layer is off, out of budget, without a key, or answers something that does not validate.

| Where | What |
|---|---|
| `migrations/0006_feedback_ai.sql` | `feedback` (append-only, once per order or purchase; `rating` null = «Ahora no»), `feedback_analyses` (append-only), `feedback_alerts` (only «Marcar atendido» changes it), `member_ai_profiles` (one per member, replaced on refresh, erased with `personalisation`), `ai_usage` (append-only: tokens and estimated cost of every call, never content), `ai_batches`; flags `ai_recommendations`, `ai_sentiment` seeded off; grants to `loyalty_service`. |
| `src/contract/api.ts` (additive) | modules `feedback` and `insights`; `HomePick.note` (the AI reason); `FeedbackDue`, `CreateFeedbackRequest`, `FeedbackAlertView`, `AdminInsightsResponse`, `AdminAiProfileView`, `AdminMemberProfile.aiProfile`; three audit actions. `errors.ts`: `details.feedback`. `flags.ts`: the two flags. `src/data/rules.ts`: `FEEDBACK_*`, `AI_*`, `FEEDBACK_TOPICS`, `AI_SEGMENTS`. `src/data/taste.ts`: `TASTE_ITEM_NAMES`, `tasteLineOf`. |
| `GET /me/feedback/due`, `POST /me/feedback` | member, flag `feedback`. 1–5 stars and an optional comment (280), or a skip; one answer per visit (`409 conflict`, `details.feedback`). A rating of 1–2 raises an alert at once, by rule, with no model call. |
| `GET /feedback/alerts`, `POST /feedback/alerts/:id/attend` | lead or admin at their store: the store's alerts and «Marcar atendido» (audited). |
| `GET /admin/insights` | admin: most ordered, viewed and searched (by first result) lines, ratings and sentiment by week and store, topics, alert counts, AI usage and cost this month. A group under 5 members is hidden. |
| `GET /admin/feedback/alerts`, `POST /admin/feedback/alerts/:id/attend` | admin, every store (the list is audited: it names members). |
| `POST /admin/members/:id/ai-profile` | admin: «Recalcular ahora», one direct call for one member, for testing (audited). |
| `src/ai/` | `claude.ts` (the client, typed retries, cost), `scrub.ts`, `sentiment.ts`, `profile.ts`, `service.ts` (queue, profiles, batches, the scheduler), `usage.ts` (budget), `cli.ts`. |

**How a comment flows.** `POST /me/feedback` stores it and returns; `ctx.ai.kick()` asks the queue
to run (never inside the request). The queue (`drainFeedback`, under a PostgreSQL advisory lock,
also every minute) scrubs the comment, sends one call (effort `low`, structured output), checks
the answer again with zod and stores it; a `negative` or `repair` result raises (or sharpens) the
store's alert. A 429 or 5xx is retried with backoff; a failure is tried again on the next runs
(three in all); a refusal or an answer out of shape is recorded and not retried.

**How picks flow.** Every night between 3 and 6 a.m. (Bogotá) one task submits a Message Batches
API run (half price) for the members who allow `personalisation` and did something since their
profile was made, and collects it when it ends (results mapped by `custom_id` = member id, each
validated, the consent read again under the member's lock before it is kept). `GET /me/home`
serves a fresh profile (7 days) first (`source: "ai"`, the Spanish reason in `note`), else the
rules. `npm run ai:refresh -- --member <id>` (one direct call), `-- --batch [--member <id>]`,
`-- --collect --wait`, `-- --queue`, `-- --sentiment --rating 2 --comment "…"` run it by hand.

**What is sent to Anthropic, and what never is.**

| Sent | Never sent |
|---|---|
| A comment's text after `scrubComment` (emails, phones, runs of 6+ digits, @handles and links replaced by marks), its stars and whether it was an order or a purchase | The member's name, cedula, contacts or id; the raw comment; the notes of an order |
| For a profile: counts by line of the menu (ordered, viewed, added to an order, first search result, tapped picks), visits by part of the day and by store id, months as a member, quiz answers, the average rating and the topics of analysed comments | Names, cedulas, contacts, order notes, comment text, typed search text (the house does not store it), amounts, the member id (a batch's `custom_id` is kept by the API, not put in the prompt) |
| The fixed catalogue: the 58 lines of `TASTE_ITEMS` with their names and tags | Anything about other members |

The model's answers are validated again (only catalogue ids, reasons up to 60 characters with no
prices or promises, summaries fitted, only known topics and segments). Log lines carry the model,
the tokens and the estimated cost, never content. Order lines and ratings are not erased when
`personalisation` is withdrawn (they record a visit), but no profile reads them without it, and
the profile itself is erased with the withdrawal.

**Cost.** Opus 5.5 lists at $4 / $20 per million input / output tokens, cache reads $0.20,
batches half. The stable system prompts and the catalogue are cached (`cache_control`). A comment
costs well under one US cent; a profile about one to three cents (half by batch). Every call is
counted in `ai_usage`; `AI_MONTHLY_BUDGET_USD` (default 50) stops every call once the month's
estimate reaches it. Thinking cannot be disabled on this model: `output_config.effort` is set on
each call (`low` for comments, `medium` for profiles) and `max_tokens` leaves room for it.

**Refusals.** Direct calls carry the server-side fallback (`fallbacks: "default"`, beta
`server-side-fallback-2026-07-01`): a policy decline is re-run on Anthropic's recommended model in
the same call. The Batches API does not accept it; a declined batch item is left to the rules. A
final `stop_reason: "refusal"` is recorded and never shown.

**Switching it off.** Either flag off in `/admin` → Gestión → Interruptores (nothing is sent from
then on; Home goes back to the rules); `AI_MONTHLY_BUDGET_USD=0`; or an empty `ANTHROPIC_API_KEY`
(rules only). `AI_JOBS=off` stops the background work in one process.

## Schema 7: the cards (Café, Plata, Oro, Negra)

The owner's decision of 30 November: four cards earned by how often a member comes AND how much they
spend, much harder than a first proposal; they replace Rumbo/Travesía/Origen in every screen (the
stamps stay as a collection and no longer decide anything).

| Where | What |
|---|---|
| `src/data/rules.ts` | `TIERS`, `DEFAULT_TIER_RULES` (the seeded proposal), `qualifiedTier` (visits AND spend AND stores), `stepTier` (up at once; down one card after `graceDays`), `tierBonus` (floor), `tierCloseness`, `checkTierRules` (strictly increasing thresholds), `LEVEL_TIERS` (old campaign audiences). Tested in `src/domain/tier-rules.test.ts`. |
| `migrations/0007_tiers.sql` | `tier_configs` + `tier_config_levels` (versioned, append-only; version 1 = the proposal), `member_tiers` (one row per member, made by a trigger on `members`), `tier_history` (append-only), `purchases.tier` / `tier_bonus`, ledger kind `tier_bonus`, every existing member at Café, grants. |
| `src/domain/tiers.ts` | the window (90 business days in Bogotá: distinct dates with a posted purchase, spend, distinct stores), `evaluateTier` (inside the member lock), `evaluateDueTiers` + `createTierJobs` (at boot and every 10 minutes: once per member per business date and per rules version; the only door down), `memberTierView`, `perksFor` (secret perks of a card not reached are sent locked, without text). |
| `postPurchase` / `reversePurchase` | the card held when the purchase is registered pays `floor(ticket cerezas × (m − 1))` as its own `tier_bonus` row («Bono Plata +7»); the reversal takes it back with the ticket. A purchase can lift the card at once (the new multiplier applies from the next purchase); a reversal can only start the grace. |
| Routes (module `tiers`) | `GET /me/tier` (member); `GET /admin/tiers`, `PUT /admin/tiers` (new version, audited `tier.config_changed`), `GET /admin/tiers/overview` (distribution without test accounts, «Cerca de subir» ≥ 80 %, «En riesgo de bajar»; audited `admin.tiers_viewed`). Admin only. |
| Views | `MemberView.tier`, `HomeNews.tierUp`, `CounterMemberView.tier`, `RegisterPurchaseResponse.tier`, `EarnedBreakdown.tierBonus` (only when > 0), `AdminMemberRow.tier`, `AdminCompositionResponse.byTier`, `CampaignAudience.tiers` (a stored `levels` is read through `LEVEL_TIERS`). All additive. |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | The API with reload (`tsx watch`), reading `api/.env`. |
| `npm run migrate` | Applies `migrations/NNNN_*.sql` that have not run, as `MIGRATION_DATABASE_URL` (else `DATABASE_URL`). Forward only. |
| `npm run seed` | The local pilot: stores, policy, three staff sign-ins, invite codes. Safe to repeat; reports whether each sign-in still opens. `npm run seed -- --reset-passwords` puts the three passwords back to the values of `api/.env`. |
| `npm run ai:refresh -- …` | Schema 6: the AI layer by hand (see «Schema 6» above). Real calls, real cost; honours the flags and the budget. |
| `npm run typecheck` | `tsc --noEmit`. Also run it in `web/` and at the repository root. |
| `npm test` | Unit tests (`src/**/*.test.ts`) and integration tests (`test/`), with `test/journey.test.ts`: the whole first day and the next morning through the real app, including a redemption at the till and its void (`npx vitest run test/journey.test.ts`). Needs the Compose database: every test file creates its own database from the migrations and drops it. Several runs can share one database server at the same time. `npx vitest run test/<module>` runs one module. |
| `npm run build` | Type check, then bundle to `dist/server.cjs` and `dist/migrate.cjs` (self-contained, no `node_modules` needed to run them). |
| `npm start` | Runs the bundle. |

Stop the database with `docker compose down` (add `-v` to erase the local data).

## Where things are

```
migrations/0001_init.sql   the whole Monday schema; never edited once applied
migrations/0002_dashboard_counter_profile.sql
                           schema 2: redemptions at the till and their voids, reward values,
                           profile details, the search indexes
migrations/0003_debt_receipts_roles.sql
                           schema 3 (30-Nov review): member debt, receipts padded to 5-3-4 and
                           burnt after a shortfall, `grain_at_counter`, the loyalty_service grants
db-init/01-roles.sql       the local login of the API (loyalty_api); run once per Compose volume
src/env.ts                 configuration, validated at boot; fails closed
src/app.ts                 the Fastify app: headers, CSRF, limits, errors, health, static, modules
src/server.ts              the process
src/db/                    pool, typed tables, migration runner, transactions, seed, first admin
src/lib/                   password, cedula, receipt, session, csrf, ratelimit, countertoken,
                           codes, cursor, audit, flags, errors, validate, csv (each with its tests)
src/domain/                what two or more modules share: ledger, stamps, purchases (post and
                           reverse), redemptions (hold, hand-over, at the till, void), the counter
                           reset code, members (and their search), staff, views, rewards, analytics
src/http/                  who is calling (auth.ts) and how a module adds a route (route.ts)
src/modules/<name>/        one folder per track: auth, me, counter, staff, admin, campaigns,
                           events (core is the foundation's own)
src/modules/README.md      WHO OWNS WHAT, the shared helpers by need, and what modules agree on
test/helpers/              a private database and a real app per test file, clients, factories,
                           expectPastTheDoor, PENDING_ROUTES (empty between rounds)
test/<module>/             each track's own tests
test/journey.test.ts       the first day of the pilot, end to end, over HTTP only: admin, lead,
                           cashier and member, each from their own browser
```

## Adding a route (for the track that owns a module)

The contract already declares it: method, path, who may call it, its flag, its status
(`ROUTES` in `src/contract/api.ts`) and its types (`Endpoints`). In the module's `index.ts`,
write the handler (a route that is declared but not written yet is `routes.stub(id)`, which
answers 501 behind the same door and is listed in `test/helpers/pending.ts` for its round; today
no route is a stub and that list is empty):

```ts
routes.handle("counter.today", { query: todayQuery }, async ({ staff, storeId, query, ctx, now }) => {
  // session, role, store, maintenance, flag and validation have already been checked
  return { storeId, businessDate: businessDate(now), entries: [], totals };
});
```

- Take the time from `now` and the database from `ctx.db`; nothing reads `process.env`.
- Anything that moves cerezas, stamps or a redemption runs inside `withMemberLock` and goes
  through `src/domain/` (`postPurchase`, `reversePurchase`, `holdRedemption`…), which posts with
  `postLedger`. The balance column cannot be written directly.
- A route with no answer body is `async () => { … }` returning nothing; the contract's 204 does the rest.
- A sign-in or any other guess at a secret calls `beginAttempt` before the hash (`lib/ratelimit.ts`).
- Refuse with `throw apiError("code")`; the codes and their statuses are in `src/contract/errors.ts`.
- Write the audit row in the same transaction (`audit(trx, …)`); it refuses personal values.
- A cedula is `cedulaParts(ctx.env.cedulaHmacKey, input)`: the hash and the last four digits.
  It never goes in a log, a URL or the audit log.
- `test/authz.test.ts` already covers the new route for every role; add the behaviour tests in
  `test/<module>/`.
- Read `src/modules/README.md` first: it says which files are yours and which are shared.

## The routes of schema 2

All under `/api/v1`. Who may call each one, its flag and its types are in `ROUTES` and `Endpoints`
(`src/contract/api.ts`).

| Route | Who | What |
|---|---|---|
| `PUT /me/profile-details` | member | The optional gender and birth year, with the `demographics` consent; every answer can be "prefer not to say" and erased. Flag `profile_details`. |
| `POST /counter/members/search` | cashier, lead, admin | Name (two words, word-prefix) or exact email: at most five rows of first name, initial and last four digits, each with a `candidateRef` that only opens the scanner. Audited with the ids returned. Flag `counter_search`. |
| `POST /counter/members/resolve` (changed) | cashier, lead, admin | `{ token, purpose: "redeem", expect?, input? }` also answers a `presenceRef` (three minutes). Without `purpose`, or with `identify`, as before. |
| `POST /counter/redemptions` | cashier, lead, admin | Spends a `presenceRef` on a reward: starts and delivers it in one step. `Idempotency-Key`. One delivered redemption per member per business day. Flags `counter_redeem` and `redeem`. |
| `POST /counter/redemptions/:id/void` | lead, admin | Gives the cerezas back the same business day, with a reason; not one's own hand-over. |
| `GET /admin/analytics/{overview,loyalty,points,members,operations}` | admin | The dashboard. Voided redemptions do not count. |
| `POST /admin/members/list`, `POST /admin/members/export` | admin | The member list with filters and sorts, and the same as CSV inside JSON (at most 5.000 rows, with a reason). Audited. |
| `POST /admin/redemptions/:id/void` | admin | Any delivered redemption, any store, any day, with a reason. |
| `GET /admin/rewards`, `PUT /admin/rewards/:id` | admin | What each reward is worth in pesos (menu price and cost), append-only, snapshotted on each redemption. |

The member's `GET /me/home?since=` tells the phone when a cashier spent cerezas at the till
(`news.redeemedAtCounter`) and when a redemption was voided (`news.voided`).

## What schema 3 changed (the 30-Nov reviews)

No new route. Every change to the contract is additive (optional fields, one flag, one ledger
kind, one audit action, error `details`):

| Where | What |
|---|---|
| `POST /counter/purchases` | The receipt is an Odoo reference padded to 5-3-4 (`422 receipt_format_invalid`, `fields.receiptRef` `invalid` or `cedula`); a burnt receipt is `409 receipt_already_registered`; `grainAmountCop` other than 0 is `422 grain_exceeds_total` (`fields.grainAmountCop: "unavailable"`, `details.flag: "grain_at_counter"`) while the flag is off; `earned.debtPaid`. |
| `POST /counter/purchases/:id/reverse`, `POST /admin/purchases/:id/reverse` | The shortfall becomes debt and burns the receipt; a cashier whose reversal would come up short gets `403 forbidden` (`details.reason: "reversal_shortfall"`, `details.shortfall`). A place stamp that another standing purchase at the same store still earns moves to it with its 20 cerezas instead of being revoked. |
| Every `counter.*` route | `403 forbidden` (`details.reason: "staff_cedula_required"`) for a cashier or a lead without their own cedula on file. |
| `POST /counter/redemptions`, `POST /counter/redemptions/consume` | `403 store_not_pilot` at a store that is not active in the pilot. |
| `POST /counter/members/id-seen`, `POST /counter/password-resets` | `403 self_redemption_blocked` on the account with the caller's own cedula. `reset_limit` carries `details.limit` (`staff_daily` or `member_cooldown`). |
| `GET /counter/today`, `POST /counter/redemptions` | Each redemption says `voidBlockedReason` when it is not voidable. |
| `POST /admin/members/:id/adjustments`, `POST /admin/members/:id/status` | `403 self_redemption_blocked` on the admin's own member account. |
| `POST /admin/redemptions/:id/void` | `403 self_redemption_blocked` for one's own hand-over. |
| `POST /admin/staff`, `PATCH /admin/staff/:id` | A cashier or lead needs a cedula (`400 validation_failed { cedula: "required" }`, except to switch them off); nobody clears or changes their own (`403 forbidden`, `details.reason: "own_cedula"`). |
| `POST /admin/members/export` | The hourly cap holds under concurrency (one export at a time per admin). |
| `POST /auth/signup` | A `cedula_taken` refusal is audited (`member.signup_refused`) and, after `SIGNUP_TAKEN_PER_INVITE_PER_HOUR` per invite in an hour, that invite answers `429 rate_limited`. |
| Views | `MemberView.debt`, `CounterMemberView.debt`, `AdminMemberRow.debt`; `LedgerEntryView.storeName`, `debtDelta`, `debtAfter`; `outstandingDebt` in `admin.points` and `admin.operations`, `reconciliation.debt` in `admin.points`. Demographics count test accounts too. |

## What schema 4 added: orders from the menu and the comandas board

`migrations/0004_orders_comandas.sql`, module `orders` (`src/modules/orders/`, tests in `test/orders/`).
A signed-in member sends an order from the menu in the app; the bar of that store sees it on
`/comandas` (web), prints it on the shop's Epson from the browser and hands it over. Payment stays
at the till and an order never moves cerezas (the cashier registers the purchase at `/barra`).

| Route | Who | What |
|---|---|---|
| `POST /me/orders` | member | Flag `table_order`, `Idempotency-Key`. A pilot store (`403 store_not_pilot`), pickup or table (`table` required), 1–20 lines of 1–20 units, a note per line up to 80. At most 3 open orders (`409 conflict`, `details.orderLimit: "open_orders"`) and 8 an hour (`429`, `"hourly"`). The code of the day, «A-1» … «A-99», «B-1» …, per store per business date. |
| `GET /me/orders` | member | Open orders and those closed in the last 12 hours. No flag. |
| `GET /orders/board?range=today\|week` | cashier, lead, admin, at their store | Open orders and what closed today (or in 7 days), the member's first name only, and the store's printer. |
| `POST /orders/:id/deliver`, `/return`, `/cancel` | cashier, lead, admin, at their store | Row-locked; doing it twice answers the order as it is; a move the status forbids is `409 conflict` with `details.orderStatus`. `cancel` takes a reason (`other` needs a note, kept out of the audit log). |
| `POST /orders/:id/print` | cashier, lead, admin, at their store | `auto` (only the first device gets `claimed: true`), `manual` (reprints counted), `failed` (unclaim). |
| `PUT /orders/printer` | lead, admin, at their store | The Epson's address and paper (58/80 mm), for every device of the store. |

Item ids are not looked up: the menu the phone serves (the Colombian 2026 menu) lives in the web app,
not in `src/data/menu.ts`, so names and prices are checked for shape and length and kept as
information. Tables: `orders` (mutable status, never deleted), `order_lines` and `order_events`
(append-only), `order_counters`; `stores.printer_*`. Audit actions `order.*` and `store.printer_set`.

## Security notes worth knowing

- **The books.** `cereza_ledger`, `consents`, `audit_log`, `policies` and `reward_values` reject
  UPDATE, DELETE and TRUNCATE by trigger, and since schema 3 the API's own login has no such
  privilege and owns nothing (`Database roles` above; `infra/README.md`, section 13). The owner's
  URL is read only by the migrations.
- **Configuration fails closed.** An https `PUBLIC_ORIGIN` on a real host means production rules
  even when `NODE_ENV` was forgotten, and a `DATABASE_URL` whose `sslmode` disagrees with
  `DATABASE_SSL` stops the boot. The driver never sees the URL's `ssl*` parameters.
- **A receipt has one spelling.** The Odoo order reference `[Orden] NNNNN-NNN-NNNN` (segments of
  up to 5, 3 and 4 digits, hyphens or spaces), stored zero padded to 12 digits (`parseReceiptRef`
  in `src/data/rules.ts`). Anything else, and a reference whose digits are the member's cedula, is
  `422 receipt_format_invalid` and is stored and audited nowhere.
- **Reversals clamp, and the rest is owed.** `reversePurchase` first puts any held reward back
  into the balance, then takes what is left down to zero; the shortfall becomes the member's debt
  in the same ledger row (`debt_delta`), every later credit pays it first (`debt_repayment` rows),
  and the receipt is burnt for good. Only a lead or the admin can reverse into a shortfall.
- **Grain at the counter is off** (`grain_at_counter`): a non-zero `grainAmountCop` is refused
  until the owner decides.

## On AWS

`api/Dockerfile` copies `api/dist`, `api/migrations` and `web/dist` (build them first). The RDS
CA bundle is not in that file: `infra/deploy.sh` downloads it and adds it as one more layer at
`/app/certs/rds-global-bundle.pem`, and the API refuses to start without it. Secrets come
from Secrets Manager; the API refuses to start in production with a missing or local value.
`PUBLIC_ORIGIN`, `RELEASE_ID` and `MIN_CLIENT_VERSION` are plain variables of the task
definition; the release is shown in the boot log and in `/api/health/ready`. The
first admin is created at boot from `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD` while
no admin exists, and must change the password at first sign-in. Deploying is done by Santiago
with `infra/deploy.sh`; an agent does not deploy.
