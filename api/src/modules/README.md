# Modules: who owns what

Ten modules (with `orders`, schema 4, and `feedback` and `insights`, schema 6), each written by one track. This page is the boundary between them and the list of
what they share.

**State on 30 November 2026, after the 0002 round (a3) and the fixes of the two 30-Nov reviews
(schema 3: `migrations/0003_debt_receipts_roles.sql`, "Decided after the 30-Nov reviews" below).**
Schema version 3. All 74 routes of the
contract have a real handler: there is no stub left, `PENDING_ROUTES` (`test/helpers/pending.ts`)
is empty again, and `test/journey.test.ts` fails if a stub comes back or that list is not empty.
Two rounds were integrated: the first four tracks, and the 0002 round (dashboard, redemption at
the till, profile details: tracks b and c on the API). Every `// SHARED-NEEDED` they left was
moved to its home below, and where two tracks had answered the same question differently one
answer was kept (see "Decided at integration" and "Decided in the 0002 round"). The rule for the
next round of features is the same one: **a track writes inside its own module folder and its own
test folder, and nowhere else.** Everything a module needs from outside is already here.

## What a track owns

| Module | Routes (ids in `ROUTES`) | Owns these paths | Suggested track |
|---|---|---|---|
| `auth` | `auth.codeRequest`, `auth.codeLogin`, `auth.signup`, `auth.logout` | `api/src/modules/auth/**`, `api/test/auth/**` | A |
| `me` | `me.*` (15 routes) | `api/src/modules/me/**`, `api/test/me/**` | A |
| `counter` | `counter.*` (10 routes) | `api/src/modules/counter/**`, `api/test/counter/**` | B |
| `staff` | `staff.*` (5 routes) | `api/src/modules/staff/**`, `api/test/staff/**` | B |
| `admin` | `admin.*` (34 routes) | `api/src/modules/admin/**`, `api/test/admin/**` | C |
| `campaigns` | `campaigns.*` (5 routes) and `selectCampaignForMember` | `api/src/modules/campaigns/**`, `api/test/campaigns/**` | D |
| `events` | `events.ingest` | `api/src/modules/events/**`, `api/test/events/**` | D |
| `orders` (schema 4; `togo`, «Pide y recoge», schema 13; «Empezar», the member's cancel and stale orders, schema 21) | `orders.*` (13 routes: the member's order from the menu or ahead to go, its card payment, and the comandas board) | `api/src/modules/orders/**`, `api/test/orders/**` | comandas |
| `feedback` (schema 6; product ratings, schema 17) | `feedback.*` (6 routes: «¿Cómo estuvo?», the store's alerts, and «Califica nuestros productos») | `api/src/modules/feedback/**`, `api/test/feedback/**` | AI layer |
| `insights` (schema 6) | `insights.*` (4 routes: Insights, the admin's alerts, «Recalcular ahora») | `api/src/modules/insights/**`, `api/test/insights/**` | AI layer |
| `tiers` (schema 7) | `tiers.*` (4 routes: «Tu tarjeta», Gestión → Tarjetas, the lists of Clientes) | `api/src/modules/tiers/**`, `api/test/tiers/**` | cards |
| `wallet` (schema 9) | `wallet.*` (6 routes: the balance in pesos, PSE banks, top-ups, the sandbox decision, the provider's webhook) | `api/src/modules/wallet/**`, `api/src/payments/**`, `api/test/wallet/**` | wallet |
| `passes` (schema 10) | `passes.*` (8 routes: which wallets, the `.pkpass`, the Google save link, Apple's pass web service) | `api/src/modules/passes/**`, `api/src/passes/**`, `api/test/passes/**` | Wallet cards |
| `identity` (schema 11) | `identity.*` (5 routes: the identity page, starting a check with the biometric consent, one session, the sandbox decision, the provider's webhook). Level 2 in person is `counter.identityInPerson` | `api/src/modules/identity/**`, `api/src/identity/**`, `api/test/identity/**` | identity |
| `push` (schema 15) | `push.*` (2 routes: register and unregister the phone's Expo push token) | `api/src/modules/push/**`, `api/src/push/**`, `api/test/push/**` | push |
| `bookings` (schema 17) | `bookings.*` (4 routes: hold a table at a house, the member's bookings, give it back, and the house's board) | `api/src/modules/bookings/**`, `api/test/bookings.test.ts` | bookings |

- A route is `routes.handle(id, schemas, handler)` in the module's `index.ts`, with as many files
  beside it as you like (`schemas.ts`, `signup.ts`…). A NEW route starts in the contract
  (`ROUTES` and `Endpoints`, additive only) and may sit as `routes.stub(id)` (501) until written;
  the foundation lists it in `PENDING_ROUTES` for that round and empties the list at integration.
- The 0002 round added fourteen routes: `me.setProfileDetails`; `counter.search`, `counter.redeem`,
  `counter.voidRedemption`; `admin.overview`, `admin.loyalty`, `admin.points`,
  `admin.composition`, `admin.operations`, `admin.listMembers`, `admin.exportMembers`,
  `admin.voidRedemption`, `admin.listRewardValues`, `admin.setRewardValue`.
- Tests go in `api/test/<module>/*.test.ts`; helpers only your module needs go in
  `api/test/<module>/helpers.ts`.
- `moduleRoutes(app, "<module>")` refuses, at compile time and at boot, a route that belongs to
  another module.

## What nobody but the foundation edits

`core` (`GET /config`) and everything shared belong to the foundation. A track does not edit:

| Path | What it is |
|---|---|
| `src/contract/**`, `src/data/rules.ts` | The API contract, the error codes, the flags, the program rules. Also read by `web/`. |
| `api/migrations/**`, `api/src/db/**` | The schema, its types, the migration runner. Migrations are numbered without gaps: two tracks adding `0002_*.sql` would collide. `EXPECTED_SCHEMA_VERSION` moves with them. |
| `api/src/app.ts`, `api/src/env.ts`, `api/src/server.ts`, `api/src/http/**` | The request pipeline. |
| `api/src/lib/**`, `api/src/domain/**` | Shared helpers (below). |
| `api/src/modules/core/**` | `GET /config`, `currentPolicy`, `activeStores`. |
| `api/test/helpers/**`, `api/test/*.test.ts` | The test harness, the factories, the foundation's own tests, and `journey.test.ts`: the first day of the pilot through every module, over HTTP only. A change that breaks it broke a seam between two modules. |
| `api/package.json`, `api/package-lock.json`, `api/tsconfig.json`, `api/vitest.config.ts`, `api/build.mjs` | No new dependency without asking: the lockfile is shared. |
| `docker-compose.yml`, `infra/**`, `AGENTS.md` | |

**If something shared is missing or wrong**, do not patch it in place. Write what you need inside
your own folder (a local function, marked `// SHARED-NEEDED: <what and why>`), keep going, and
list it in your final report. The foundation moves it to its place once, for everybody.

The foundation's tests never assert a status a handler decides. They use `expectPastTheDoor`
(`api/test/helpers/expect.ts`), which passes for a stub's 501 and for whatever a real handler
answers. Replacing a stub must not make one of them fail; if it does, that is a foundation bug to
report, not a test to edit.

## Running only your tests

```bash
docker compose up -d db                      # once, at the repository root
cd api
npx vitest run test/counter                  # one module
npx vitest run test/counter/purchases.test.ts
npx tsc --noEmit                             # the whole API, always
npx vitest run                               # everything, before handing back
```

Several tracks can run the suite at the same time on one database: every test file creates its
own database, named with the pid of its worker, and a run never drops a database whose process
is alive. Do not run `docker compose down` while another track may be testing.

## Shared helpers, by need

**The request.** `http/route.ts` has already checked, before your handler runs: the per-IP limit,
CSRF, the session and the role, the store, the client version, maintenance, the feature flag, the
`Idempotency-Key` (as `idempotencyKey`), and your zod schemas (`params`, `query`, `body`). The
handler gets `{ member | staff, storeId, body, ctx, now, request, reply }`. Return the response
body; a 204 route returns nothing.

| Need | Use | In |
|---|---|---|
| Refuse | `throw apiError("code", { fields, details, retryAfter })` | `lib/errors.ts` |
| Validate | `z`, `zCedulaInput`, `zPasswordInput`, `zName`, `zStoreId`, `zUuid`, `zIsoDate` (a date that exists), `zIsoDateTime`, `zPageQuery`, `parseWith`; `oneShapeOf` for a body with two shapes (never `z.union`: it answers `{ body: "invalid" }`) | `lib/validate.ts` |
| Now | `now` from the handler input, never `new Date()`; `businessDate`, `startOfBusinessDate`, `endOfBusinessDate`; `BUSINESS_TZ` when SQL has to name the zone | `lib/time.ts` |
| A transaction | `withTransaction`; for anything about one member, `withMemberLock(db, memberId, (trx, member) => …)`; `withSavepoint` to catch an expected constraint | `db/tx.ts` |
| Find a member | `findMemberByCedula`, `findMemberByCedulaHmac`, `findMemberById`, `cedulaMatchesMember` (all skip deleted accounts) | `domain/members.ts` |
| A cedula | `cedulaParts(key, input)` gives the hash and the last four; never log, never audit | `lib/cedula.ts` |
| Move cerezas | `postLedger` (a credit pays any debt first, 0003), `postLedgerOnce` (idempotent), `takeBack` (clamped; the rest becomes debt, 0003), `postStampBonus`, `currentAccount` (balance and debt under the lock) | `domain/ledger.ts` |
| A stamp | `grantStamp`, `liveStamps` | `domain/stamps.ts` |
| A purchase | `requireReceipt` / `requireReceiptRef`, `assertReceiptIsNotCedula` (0003), `findPurchaseByIdempotencyKey`, `assertStoreOpen` (purchases and, since 0003, redemptions at the counter), `assertReceiptNotBurnt`, `assertPurchaseAllowed`, `postPurchase`, `reversePurchase`, `reversalWindow`, `toPurchaseViews` | `lib/receipt.ts`, `domain/purchases.ts` |
| A redemption | `holdRedemption`, `releaseRedemption`, `consumeRedemption` (with `staffCedulaHmac`: `self_redemption_blocked`), `activeRedemption`, `settleRedemptions` | `domain/redemptions.ts` |
| A redemption at the till, and its void (0002) | `redeemAtCounter` (the rules in their order), `findRedemptionByIdempotencyKey`, `redemptionsOn` (the day's count, voided ones included), `voidWindow` (who may void until when), `voidRedemption` | `domain/redemptions.ts` |
| Find members by name or email (0002) | `nameWords`, `searchMembersByName` (`word_prefix` or `contains`), `findMembersByEmail` | `domain/members.ts` |
| What a reward is worth in pesos (0002) | `currentRewardValues`, `rewardValueNow`, `exposureOf` | `domain/rewards.ts` |
| A dashboard number (0002) | `resolveRange`, `programStart`, `ratio`, `suppressGender`, `suppressAge`, `withAnalyticsSnapshot` (read-only snapshot, 5 s, else `503`), `addDaysToDate`, `daysBetween`, `daysSinceStart` | `domain/analytics.ts` |
| A CSV | `toCsv`, `csvCell` (BOM, `;`, CRLF, formula cells defused) | `lib/csv.ts` |
| The counter reset code | `issuePasswordReset` (counter; it locks the staff row itself, so "three a day" holds for any caller) and `redeemPasswordReset` (auth) | `domain/resets.ts` |
| The staff setup code | `issueSetupCode` (admin) and `redeemSetupCodeResult` (staff); `staffRef`, `staffRefs` | `domain/staff.ts` |
| A password | `ctx.hasher.hash / verify / verifyDummy`; `assertPasswordAcceptable(password, { cedula })` when the request carries the digits, `{ account: { key, hmac } }` when only the keyed hash is on file (a signed-in change) | `lib/password.ts` |
| Slow down guessing | `beginAttempt` BEFORE the hash, `clearThrottle` after a right answer, `throttleSubject`. Kinds: `member_login`, `staff_login`, `staff_setup`, `password_change`, `login_code` | `lib/ratelimit.ts` |
| Sessions | `openMemberSession`, `openStaffSession` (given a transaction, the cookie is set only when the handler returns: a rollback leaves no cookie); `retireCookieSession` before opening one on a browser that already had one; `endSession` (sign-out, takes a transaction) and `closeSession`; `cookieSession`, `revokeAllSessions`, `requestOrigin` | `http/auth.ts`, `lib/session.ts` |
| The counter QR and `memberRef` | `ctx.tokens.issueCounterToken / verifyCounterToken / issueMemberRef / verifyMemberRef` | `lib/countertoken.ts` |
| A search hit and a QR read to redeem (0002) | `ctx.tokens.issueCandidateRef / verifyCandidateRef` (`LBC1.`, five minutes); `isCandidateRef(text)` and `CANDIDATE_REF_PREFIX` to tell one from a memberRef by its spelling; `ctx.tokens.issuePresenceRef / readPresenceRef` (`LBP1.`, three minutes; `readPresenceRef` does not judge expiry); `tokenProof`; `PresenceVia` | `lib/countertoken.ts` |
| What the app sees | `buildMemberView`, `rewardViews`, `toLedgerEntryView` (with `storeNames`, 0003), `toStampView`, `toRedemptionView`, `toContactView`, `toConsentRecord`, `toStoreView`, `toPolicyView`, `counterName`, `currentConsents`, `hasConsent` | `domain/views.ts` |
| A page of a list | `decodeCursor`, `pageOf`, `encodeCursor`; `DEFAULT_PAGE_SIZE` | `lib/cursor.ts`, `lib/validate.ts` |
| Who did what | `audit(trx, { action, actor, target, storeId, ...requestOrigin(request), details })`, in the same transaction; `at: now` when the line is later counted against `now`; `looksLikeCedula` for typed reasons | `lib/audit.ts` |
| Flags | `ctx.flags.get / all / assertOn`; to change one, `ctx.flags.write(trx, …)` beside its audit row and `ctx.flags.invalidate()` AFTER the commit (`set` is for tests and scripts) | `lib/flags.ts` |
| The AI layer (schema 6) | `ctx.ai` (`kick`, `drainFeedback`, `refreshMember`, `submitBatch`, `collectBatches`); `raiseAlert`; `feedbackDue`, `feedbackSubject`, `listAlerts`, `attendAlert`; `homePicks` reads a fresh AI profile first. Nothing but `src/ai/` talks to Anthropic | `src/ai/`, `domain/feedback.ts`, `domain/picks.ts` |
| A program number | every limit lives in `src/data/rules.ts` (`TICKET_MAX_COP`, `MEMBER_DAILY_PURCHASES`, `TYPED_CEDULA_MISSES_PER_HOUR`, `MEMBER_DAILY_REDEMPTIONS`, `LEAD_VOIDS_PER_DAY`…), never in a module | `src/data/rules.ts` |
| What a form field can be | `normaliseCedula`, `normaliseContact`, `CEDULA_MIN_DIGITS`/`MAX`, `NAME_MIN_LENGTH`/`MAX`: one reading for the server and the browser's forms (`lib/cedula.ts`, `lib/validate.ts` `zName` and `me/contacts.ts` read them from here) | `src/data/rules.ts` |
| The policy in force, the stores | `currentPolicy`, `activeStores` | `modules/core/index.ts` |

## Agreements between modules

Two modules that touch the same rows must spell them the same way. These are fixed:

**Ledger sources** (`sourceType`, `sourceId`, `kind`). The unique key is how a movement is found
again and never posted twice.

| Movement | `kind` | `sourceType` | `sourceId` | Written by |
|---|---|---|---|---|
| Welcome, 100 | `welcome` | `signup` | the member id | `auth` (sign-up) |
| The ticket | `purchase`, `grain_bonus` | `purchase` | the purchase id | `postPurchase` |
| A new stamp, 20 | `stamp_bonus` | `stamp` | the stamp id | `postStampBonus` |
| A hold, and its return | `redemption`, `redemption_release` | `redemption` | the redemption id | `domain/redemptions.ts` |
| A redemption at the till, and its void (0002) | `redemption`, `redemption_release` | `redemption` | the redemption id | `redeemAtCounter`, `voidRedemption` |
| A reversal (0003: `debt_delta` = the shortfall, even with `delta` 0) | `reversal` | `purchase` | the purchase id | `reversePurchase` |
| A credit paying a debt (0003) | `debt_repayment` | `ledger` | the id of the credit row | `postLedger`, right after that credit |
| An adjustment | `adjustment` | `adjustment` | the request's `Idempotency-Key` | `admin`, with `postLedgerOnce` |

**The wallet (schema 9)** has its own book, `wallet_ledger`, in pesos, written only by
`postWallet` (`domain/wallet.ts`) under `withMemberLock`. A top-up credit is `kind: topup`,
`sourceType: topup`, `sourceId` = the top-up id, written only by `settleTopup`
(`modules/wallet/settle.ts`). Spending the balance at the counter (`kind: spend`, `sourceType:
purchase`) is not written yet.

**The Wallet card (schema 10)** writes no book. Triggers of `0010_wallet_passes.sql` on
`cereza_ledger`, `stamps`, `member_tiers` and `members` raise `wallet_passes.change_seq` inside the
same transaction; `src/passes/updater.ts` sends the Apple push and the Google PATCH after commit.
A new way to move what a pass shows needs no code here, as long as it goes through those tables.

Every row a purchase causes carries `purchaseId`: that is how a reversal knows what to take back
(the ticket rows by `purchaseId`; a stamp's bonus by `stampId`, because since 0003 a stamp can
move to another purchase). A `debt_repayment` copies `purchaseId`, `redemptionId`, `stampId` and
`storeId` from the credit it pays from.

**Welcome stamps.** Sign-up grants `WELCOME_STAMPS` stamps of family `welcome` with keys
`welcomeStampKey(0)` and `welcomeStampKey(1)` through `grantStamp`, and posts no bonus for them.

**Audit targets.** `target.type` is one of `AuditTargetType` (`member`, `staff`, `purchase`,
`redemption`, `store`, `invite_code`, `flag`, `policy`, `campaign`, `session`, and `reward` since
0002); `target.id` is the row's id.

**`counter.member_resolved` details (0002).** `purpose` is spelled with the contract's
`ResolvePurpose` (`identify`, `redeem`) for the resolve route, by QR and by typed cedula alike; a
typed cedula that matched nobody at the other two counter doors says `id_seen` or
`password_reset`. A QR resolve also writes `via` (`scan | cedula | name | email`) and `input`
(`camera | keyboard`), and `matched` when the page sent `expect`. `details` holds ids, amounts and reason codes, never a cedula, a name or a contact.

**Codes.** A reset or setup code is hashed only by `resetCodeHash` / `setupCodeHash`
(`lib/codes.ts`), which fix the key. The `domain` functions above already do it.

**`me` and `campaigns`.** `GET /me/home` (module `me`) calls `selectCampaignForMember` from
`modules/campaigns/select.ts`. The signature is fixed; `me` only imports it. It answers null
while the `campaigns` flag is off (the Monday default).

**`events` and `campaigns`.** `POST /me/events` (module `events`) writes campaign events into
`campaign_events` with `type` `shown | tapped | dismissed` (the wire names drop the `campaign_`
prefix); `campaigns` reads them for the cap and the numbers.

**A deleted member.** `status = 'deleted'` with `deleted_at` set, `name` null, contacts removed,
sessions revoked, any held reward released, open reset codes cancelled, and what a withdrawal of
`personalisation` erases erased too (`taste_answers`, `member_events`). The cedula is then free
for a new sign-up. Only `admin.setMemberStatus` does it. The books keep their rows by member id.

**Lock first, then write.** Take `withMemberLock` before inserting anything for a member. A
transaction that inserts first and locks afterwards can deadlock with another one; the loser gets
`503 unavailable`.

**Lock order.** When a transaction needs both, the staff member's own row (`FOR NO KEY UPDATE`)
comes BEFORE the member's. The counter does it for every typed cedula (`withStaffTurn`), and
`issuePasswordReset` locks the staff row again inside. A transaction that holds a member and then
locks or updates that staff row can deadlock with the counter (the loser gets `503`).

**Push notifications (schema 15)** write no book. See "Push notifications" below.

## Push notifications (schema 15)

The Expo app wraps the web app; its native shell gets an Expo push token and the page registers it
with the member's session cookie. Flag `push_notifications` (on by default, `0015_push_devices.sql`).

| Route | Body | Answer |
|---|---|---|
| `push.register`: `PUT /me/push-devices` | `{ token, platform: "ios" \| "android", appVersion? }` | `{ registered: true }` |
| `push.unregister`: `POST /me/push-devices/unregister` | `{ token }` | `{ unregistered: boolean }` |

- `push_devices` holds one row per token (UNIQUE), never deleted. Register is an upsert by token
  under the caller's session; a token another member held is **moved** to the caller (one phone,
  one live owner). A revoked token comes back when registered again. Unregister revokes only the
  caller's own token (`false` for anyone else's or an unknown one). The token is
  `ExponentPushToken[…]` or `ExpoPushToken[…]`, 20 to 200 characters (`PUSH_TOKEN_PATTERN`).
- `revokeSession` (sign-out, a replaced session) revokes the devices registered under that session;
  `revokeAllSessions` for a member (counter reset, password reset, suspension, deletion) revokes all
  their devices, except those of a spared session (a password change keeps the current one).
- Sending (`src/push`): `PUSH_PROVIDER` empty (none), `log` (development only, refused in
  production) or `expo` (`https://exp.host/--/api/v2/push/send`, optional `EXPO_ACCESS_TOKEN`,
  never logged). At most 100 messages per request; a transport failure is tried once more; a
  ticket `DeviceNotRegistered` revokes that token (`device_not_registered`).
- **After the commit.** A handler collects `PushNotice`s in a list inside its transaction and calls
  `ctx.push.notify(list)` once the transaction returned: a rollback sends nothing, a send never makes
  the request wait or fail. A crash between commit and send loses that push (accepted: a courtesy).
- What is sent (words in `copy.push`, `src/i18n/strings.ts`; never a cédula, a full name, a note or a comment):

| Event | Where | Title / body | `data.path` |
|---|---|---|---|
| An order (any mode) moves to `delivered` on the comandas board (once; delivering again sends nothing) | `orders.deliver` | «Tu pedido está listo» / «Pedido <code> en <sede>. ¡Que lo disfrutes!» | `/table?pedido=<orderId>` |
| A purchase at the counter credits cerezas (not on an idempotent replay) | `counter.registerPurchase` | «Brújula» / «Sumaste N cerezas en <sede>» | `/home/historial` |

## The door: a code to the mobile (schema 16, 21-Dec; Twilio Verify and schema 19, 29-Dec)

A member signs in, and an account starts, **only** with the six digits Twilio Verify sends to a mobile.
There is no password door and no counter reset for members any more (`auth.login`,
`auth.passwordResetConsume`, `me.changePassword` and `counter.passwordReset` are gone; staff keep their
username and password). Migration 0019 revoked every member session that existed. Changing the mobile
needs a FRESH session (`me/reauth.ts`, migration 0020): opened, or re-confirmed with a code to the
number on file (`me.reauthCodeRequest`, `me.reauth`), less than `PHONE_CHANGE_FRESH_MINUTES` ago;
otherwise `403 reauth_required`. A session copied from an open phone cannot take the account along.

| Route | What it does |
|---|---|
| `auth.codeRequest` `POST /auth/code` | The number as typed and the selector's country, or (29-Dec, while `LOGIN_CODE_EMAIL=on`) an email. Turnstile first when on; then the number is read for that country (libphonenumber, `lib/phone.ts`), refused outside `OTP_ALLOWED_COUNTRIES`, counted (`otp_requests`: resend, per address, per network, the house's day) and sent through `src/otp`. The same answer whether or not the address has an account. |
| `auth.codeLogin` `POST /auth/code/login` | The number or the email, and the code. Checked against Verify (`approved` or nothing). A number with an account: `signed_in`, session cookie, phone marked verified. Without one: `new_phone` with a short-lived, single-use proof (`phone_proofs`, hashed) and no session. An email: `signed_in` for the account that VERIFIED it, else `unknown_email` (accounts are made with the mobile). |
| `auth.signup` | Name, consents, the number and its proof. The proof is spent in the same transaction that creates the account. |
| `me.phoneCodeRequest` `POST /me/contacts/phone/code` + `me.addContact {kind:"phone", value, code}` | A new mobile for the signed-in member: it replaces the old one only once its code is right. The phone is never removed (`phone_is_door`). |

`LOGIN_CODE_PROVIDER` (`src/otp`):

| Value | What happens |
|---|---|
| empty | `503 login_code_unavailable`: nobody can sign in or sign up; the app says so |
| `log` | development only (refused in production): the digits go to the server's console; no Twilio |
| `twilio` | Twilio Verify (`TWILIO_VERIFY_SERVICE_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`; the auth token is refused), by SMS or WhatsApp (`LOGIN_CODE_CHANNEL`), in the app's language |

`LOGIN_CODE_EMAIL=on` (29-Dec, Santiago) opens the email door: `POST /auth/code` and `/auth/code/login` take an
`email`, and an email joins an account only with its code (`me.emailCodeRequest`, then `me.addContact`
with `kind: "email"` and the code; fresh session required). Only a VERIFIED email signs in, and one account per
verified email (`member_contacts_email_identity`, 0022: `409 email_taken`). With Twilio the Verify service needs
its email channel (SendGrid integration + template) configured in the console; without it the send fails as
`503 otp_failed`. The development sender (`log`) prints the code for an email too.

- Verify's errors map to ours: 60200 → `400 validation_failed {phone}`, 60202/60203 → `429 rate_limited`
  (`otpLimit: "sender"`), 60605/60410 → `403 otp_number_blocked`, a 404 on the check → `410 login_code_expired`,
  `pending` → `400 login_code_invalid`, anything else → `503 otp_failed` with Twilio's numeric code in the log.
- The server's own throttle (`login_code` kind) slows the guesses before Verify is asked; a right code clears it.
- The audit lines (`member.login_code_sent`, `member.phone_verified`, `member.login`) name the request row,
  the channel and the proof id, never the number nor the code. The log carries Verify's sid and the last four digits.
- An account born at this door has no cedula: the first document a lead holds at `counter.idSeen` or
  `counter.identityInPerson` becomes the account's (`matchOrAttachCedula`; `409 cedula_taken` if another live
  account has it). `password_resets` stays as history: nothing writes it any more.

## Decided at integration (one answer where two tracks had two)

| Question | Kept | Was |
|---|---|---|
| Where `weak_password` says why | Always `fields.password`, whatever the request calls its field. The contract says so and both web clients read it there. | `auth`/`me` answered `fields.newPassword` for the reset and the change; `staff` answered `fields.password`. |
| A refused sign-in in the audit log | Every one leaves a line (`member.login_failed`, `staff.login_failed`); the target is named only when the account exists; the typed cedula or username never. Same work for both cases. | `auth` wrote it only when the cedula had an account; `staff` always. |
| "Changing" to the same password | `400 validation_failed { newPassword: "invalid" }` for members and staff. | Only `staff` refused it. |
| A password built from one's own cedula, at a signed-in change | Refused (`contains_cedula`) for a member, and for a staff member whose cedula is on file. | Only `me` checked, with a local function. |
| Guesses at the current password | Throttle kind `password_change`, subject per person. | `me` borrowed `member_login`, `staff` borrowed `staff_login`. |
| The audit row of a sign-out | In the transaction that revokes the session (`endSession`), members and staff. | `staff` did, `auth` wrote it after. |
| A consent toggled while no policy is published | `409 policy_outdated`, the sign-up's answer. No new error code: the web keeps an exhaustive map of them. | Sign-up `policy_outdated`, the toggle `conflict`. |
| What goes when the permission to keep it goes | Taste answers and usage events are erased by the member's withdrawal of `personalisation` AND by an admin deletion. | Only the withdrawal erased them. |
| A missing enum field (`reason` of a reversal) | `required`, like any missing field. | `invalid`. |
| The level shown to staff and matched by a campaign | The level HELD today (`levelHeld`), in the counter view, the admin row and `audience.levels`. | Already the same in the three; written down here. |

Not changed, and deliberately different: the counter answers `404 member_not_found` for a typed
cedula with no account; the panel answers `404 not_found` for a member id that does not exist.

## Decided in the 0002 round (a3)

| Question | Kept |
|---|---|
| The spelling of a resolve's purpose | The contract's: `identify` (the default, which the counter page omits) and `redeem`, on the wire and in the audit line. Track c had written `resolve` in the audit details. |
| How `expect` tells a candidateRef from a memberRef | `isCandidateRef` of `lib/countertoken.ts` (the prefix `LBC1.`); the module's private copy of the prefix is gone. |
| Who voids a delivered redemption | A lead at the till, the same business day, at that store, never their own hand-over (`403 forbidden`) nor on the account with their own cedula (`self_redemption_blocked`), at most `LEAD_VOIDS_PER_DAY` (then `429` until local midnight). An admin at the till has no cap; from the panel (`admin.voidRedemption`), any store, any day. |
| Does a void give the day back | No: a voided redemption still counts toward `MEMBER_DAILY_REDEMPTIONS` (`redemptionsOn`, `redeemedToday`). It stops counting in every total of redemptions: `counter.today`, `admin.summary`, the dashboard. |
| Staff on their own account | Blocked for every reward path, app hold handed over, till redemption and void (owner, 30-Nov: `self_redemption_blocked`). |
| A typed cedula with `purpose: "redeem"` | `400 validation_failed { purpose: "unknown" }`: only a QR read mints a presenceRef. |
| A redemption sheet sent twice | The same `Idempotency-Key` gives the first answer, even after the three minutes of the presenceRef; another key on a used code is `409 presence_used`, unless the day's cap answers first (`429 redemption_daily_limit`). |
| A deleted member's profile details | `gender`, `birth_year` and `demographics_asked_at` are nulled with the name; the schema also refuses a deleted row that keeps them. |
| A counter search with no hit and with too many | The same body shape, `{ items: [], tooMany }`, never a 404; every search is audited with the ids returned; no per-person cap (owner, 30-Nov). |

## Decided after the 30-Nov reviews (schema 3)

The security and money review (`analisis/mvp-brujula/informes/revision-seguridad-dinero-30nov.md`)
and the browser review, with the owner's decisions. Each finding is a test in `test/review-money.test.ts`,
`test/review-access.test.ts`, `test/db-roles.test.ts` or `test/migration.test.ts` (0003).

| Finding | Kept |
|---|---|
| B1, S1: a reversal that comes up short | The shortfall is the member's debt (`members.debt`, `cereza_ledger.debt_delta`/`debt_after`, one door like the balance); every later credit (purchase, stamp, void, release, adjustment) pays it first in a `debt_repayment` row; while it is above zero the balance is zero (checked at commit). The receipt is burnt (`purchases.receipt_burnt`, in the unique index). A cashier may not reverse into a shortfall (`403 forbidden`, `details.reason: "reversal_shortfall"`): a lead or the admin. |
| B2, S2: receipts | `parseReceiptRef` (rules): `[Orden] (\d{1,5})[- ](\d{1,3})[- ](\d{1,4})`, stored padded 5-3-4; anything else, or the member's own cedula in it, is `422 receipt_format_invalid` and is never stored nor audited. |
| S3: demographics by toggling the test mark | Demographics count every live account, test or not. |
| S4: staff without a cedula | Every counter route refuses a cashier or lead without one (`403 forbidden`, `details.reason: "staff_cedula_required"`); creating or editing one needs it; nobody clears or changes their own (`details.reason: "own_cedula"`). |
| S5, N3: staff on their own account | `403 self_redemption_blocked` for "cédula vista" and the reset code at the counter, an adjustment or a status change from the panel, and a void of one's own hand-over from the panel. |
| S6: the API ran as the owner | Migrations as the owner (`MIGRATION_DATABASE_URL`); the API as a member of `loyalty_service` (0003 grants). Production refuses to start as the owner (`db/roles.ts`). |
| S7: beans at the counter | Behind `grain_at_counter` (off): a non-zero `grainAmountCop` is `422 grain_exceeds_total` with `fields.grainAmountCop: "unavailable"`. |
| N1: export cap | Counted, exported and audited in one transaction behind the admin's own row lock. |
| N2: redemptions at a store out of the pilot | `403 store_not_pilot`, at the till and for a held reward. |
| N5: sign-up oracle | Every `cedula_taken` is audited (`member.signup_refused`, the account as target, never the number); `SIGNUP_TAKEN_PER_INVITE_PER_HOUR` per invite, then `429` for that invite. |
| Browser S1, S2 | `voidBlockedReason` on every counter redemption; `details.limit` on `reset_limit`. |
| Browser S3 | A place stamp moves to the earliest standing purchase at that store while fresh, with its bonus; otherwise it is revoked as before. |
| Browser N10 | `LedgerEntryView.storeName` is `stores.name` ("Calle 93"); every reversal row says `labelArgs.reverses: "purchase"`. The words on screen are the web's. |

## Accepted risks (owner, 30-Nov-2026)

- **N4. Name search can enumerate.** Two words, word prefix, at most five rows of first name,
  initial and last four digits, every search audited with the ids returned, no per-person cap
  (owner decision 5 of design D). A volume alert per person is a later improvement.
- **N6. What a deletion keeps.** `cedula_hmac`, `cedula_last4`, `password_hash`, the balance, the
  debt and `campaign_events` stay on the deleted row (the books need the id). Habeas data review later.
- **N7. A lead can take over an account whose cedula they know**, through the counter reset code
  (with the document checks ticked). Limited by the 24-hour freeze of redemptions after a reset,
  three codes a day per person, one per member per day, the audit line, and since schema 3 never
  on the lead's own account.
- **Debt is not forgiven.** There is no route to write a debt off; an adjustment pays it like any
  credit. Shortfalls recorded before schema 3 were not turned into debt (their receipts are burnt).

## Decisions still open (ask the owner, do not guess)

- Beans at the counter: `grain_at_counter` is off. The menu still promises double on a bag of
  beans (`pointsForItem`, "Suma 88 cerezas" for a PAZ 340 g of 44.100), which is what
  `ticketPoints` gives when the beans are declared; the web hides that promise while the flag is
  off. Switch it on when the counter page offers the field.
- The allowance of typed cedulas that match nobody (`TYPED_CEDULA_MISSES_PER_HOUR = 20` per staff
  member per hour): the rule is the counter track's own; confirm it and its number.
- What a deletion keeps: `cedula_hmac`, `cedula_last4`, `password_hash`, `campaign_events` and the
  balance stay on the deleted row (the books need the id; the rest is a choice).

- Which printed number the cashier types (the plan proposes the total without tip).
- Whether the real Odoo order reference at the pilot store is `session-login-sequence`, 5-3-4
  (`parseReceiptRef` refuses anything else since schema 3). Check two real tickets.
- Whether a member reset at the counter may be issued again the same day when the first code was
  never used (today: yes; a USED reset blocks the next for 24 hours).
