# Identity: the seam between verification level 2 and a provider

Verification level 2 (schema 11, `migrations/0011_identity.sql`) has **two paths**, and the member
chooses:

1. **A provider** (biometric, optional, with consent): the member photographs their document and
   does a liveness check («prueba de vida») on the provider's own page. Module `modules/identity`,
   this folder for the provider.
2. **In person at a store** (no biometrics): a lead or an admin holds the physical cédula, ticks
   "original" and "the photo is this person", and types its number
   (`POST /api/v1/counter/members/identity-in-person`, `counter.identityInPerson`). Decreto 1377 de
   2013, art. 6: no activity is conditioned on giving sensitive data, so this path always exists
   when the provider's does (both behind the `identity_verification` flag).

Either way the number is compared as the keyed hash the sign-up stored (`cedulaHmac`,
`CEDULA_HMAC_KEY`): never in clear, never stored, never logged.

| File | What |
|---|---|
| `types.ts` | `IdentityProvider`, the normalised statuses and decision, `IdentityProviderError` |
| `sandbox.ts` | development provider: no images, no network, the member decides |
| `didit.ts` | Didit: hosted sessions, the decision endpoint, signed webhooks |
| `index.ts` | `createIdentityProvider(env)`: picks one from `IDENTITY_PROVIDER` |

## Choosing the provider

`IDENTITY_PROVIDER` in `api/.env` (Secrets Manager / task definition on AWS):

| Value | Behaviour |
|---|---|
| empty | none: `GET /me/identity` says `enabled: false`; starting a check is `403 feature_off` (`details.flag: "identity_verification"`). The in-person path still works with the flag on. |
| `sandbox` | development only (the API refuses to start with it in production). Starting a check sends the member to the app page `/home/verificar/sandbox?session=<id>`, which calls `POST /me/identity/sessions/:id/sandbox`. No webhooks. |
| `didit` | Didit, with `DIDIT_API_KEY`, `DIDIT_WEBHOOK_SECRET`, `DIDIT_WORKFLOW_ID` and optionally `DIDIT_BASE_URL` (default `https://verification.didit.me`) |

The `identity_verification` flag (admin panel, off by default) must also be on. The webhook has no
flag: a decision already taken settles even with the flag off.

**The sandbox and the document number.** A real provider reads the number off the document; the
server hashes it with the cédula key and compares it with the account's `cedula_hmac`. The sandbox
has no document and the server never holds the cédula in clear, so its approval says
`sandboxDocument: "member"` ("the document is the member's own cédula"), which the module treats as
a matching hash only when the provider IS the sandbox and the process is not in production. The
sandbox body `{ outcome: "approved", reason: "cedula_mismatch" }` plays somebody else's document,
`{ outcome: "approved", reason: "registry_invalid" }` a Registraduría that does not match.

## Rules every provider keeps

- **No image reaches our server**: the check happens on the provider's page.
- The provider is told our session id (`vendor_data`) and an opaque member reference (their
  internal id), never the cédula, the name or a contact.
- `documentNumber` / `personalNumber` of a decision are hashed and compared, then dropped: not
  stored (only the document type and the last four), not audited, not logged.
- A webhook only says "look again": the decision is read back from the provider's API with our key.
- Statuses are normalised to `pending | approved | declined | resubmission | expired | error`.
- Errors are `IdentityProviderError` whose message names the call and the HTTP status only.

## The path of a check

1. `POST /me/identity/sessions` (idempotent; `acceptBiometrics: true` and the current
   `consentVersion`, `IDENTITY_CONSENT_VERSION` in `src/data/rules.ts`). Appends the consent row
   (`consents.purpose = 'biometrics'`, `text_version`), saves the session `created`, calls
   `createSession` OUTSIDE the transaction, then marks it `pending` with the provider's id and page.
   - One open session per member: while one is `created`, `pending` or `resubmission`, any key gets
     THAT session and its redirect (no new attempt, no new consent row).
   - `IDENTITY_ATTEMPTS_PER_DAY` (3) per Bogotá day, else `429 identity_attempts_exhausted`
     (`retryAfter` to midnight). A start the provider refused (`error`, no provider id) does not count.
   - Level 2 already: `409 identity_already_verified`.
2. The member finishes on the provider's page and comes back to `${PUBLIC_ORIGIN}/home/verificar/<id>`,
   which polls `GET /me/identity/sessions/:id` (the server asks the provider at most every 5 s).
3. The provider's webhook (`POST /api/v1/identity/webhook/<name>`) or the poll goes through
   `settleIdentity` (`modules/identity/settle.ts`), under the member's lock. An approval counts only
   if the document's number hashes to the account's cédula (`cedula_mismatch` otherwise;
   `document_unreadable` when no number was read) and, when the provider ran the Registraduría
   check, it was a `full_match` (`registry_invalid` otherwise). Then `members.verification_level = 2`
   (never lowered), `identity_verified_via = 'provider'`, and the audit lines
   `identity.session_settled` and `member.identity_verified`.
4. An open session older than `IDENTITY_SESSION_EXPIRY_MINUTES` (60) expires on the next read, after
   one last poll. A later decision from the provider still settles it.
5. Withdrawing the biometric consent: `PUT /me/consents/biometrics { granted: false }` (a new row;
   granting there is refused: it is given only by starting a check). Libertario holds no biometric
   data; what the provider holds follows its retention settings (below).

## Didit: what Libertario needs

Built from docs.didit.me (read 2026-12-01). Before switching it on, someone at Libertario:

1. Opens a Didit business account (business.didit.me) for the legal entity. Database validation
   against the Registraduría needs a paid plan or a first top-up (else the decision says
   `database_validation_not_performed_reason: feature_not_unlocked`).
2. Builds a **workflow** in the console with: ID document verification (Colombian cédula, both
   sides; CE and passport if wanted), **passive liveness**, **face match** (selfie against the
   document photo) and **database validation** for Colombia (service `col_cedula`, Registraduría /
   ANI). Copies its id → `DIDIT_WORKFLOW_ID`.
3. Creates an **API key** (needs create and read of sessions) → `DIDIT_API_KEY`.
4. Adds a **webhook destination** with URL `${PUBLIC_ORIGIN}/api/v1/identity/webhook/didit`
   (e.g. `https://brujula.libertariocoffee.com/api/v1/identity/webhook/didit`), payload version v3,
   event `status.updated` at least; copies its secret → `DIDIT_WEBHOOK_SECRET`. The route answers
   200 to every correctly signed notice, 401 to a bad signature or a timestamp more than 300 s
   away, 503 when Didit's decision endpoint does not answer (Didit retries twice; the poll covers
   the rest).
5. Sets **data retention** (Console → App Settings → Data retention) to the shortest period the
   legal team accepts (Didit allows 1 month to 10 years; defaults are 1 to 10 years by plan), and
   records it in the data-treatment policy, which must name Didit as processor (encargado) and the
   international transfer.
6. Puts the three values in `api/.env` locally (git-ignored) or Secrets Manager on AWS, sets
   `IDENTITY_PROVIDER=didit`, and tries it with Didit's sandbox application first.

How the adapter talks to Didit:

| Step | Call |
|---|---|
| Start | `POST {base}/v3/session/`, header `x-api-key`: `workflow_id`, `vendor_data` (our session id), `callback` (the app's result page), `metadata.member_ref`, `language: "es"`, `session_expiration_time` (3600 s, Didit's minimum). Answer: `session_id`, `url` |
| Decision | `GET {base}/v3/session/{session_id}/decision/`, `x-api-key`. Top `status`; `id_verifications[0]` (`status`, `document_type`, `document_number`, `personal_number`, `issuing_state`, `warnings`), `liveness_checks[0]`, `face_matches[0]`, `database_validations[0]` (`status`, `match_type`) |
| Statuses | Approved → approved; Declined → declined; Resubmitted → resubmission; Expired, Abandoned, Kyc Expired → expired; Not Started, In Progress, In Review (and anything new) → pending. Case-insensitive |
| Webhook | `X-Timestamp` within 300 s; `X-Signature` = hex HMAC-SHA256(secret, raw body) or `X-Signature-V2` = hex HMAC-SHA256(secret, compact JSON with keys sorted); the `-Previous` variants during a secret rotation. Then the decision is fetched as above |

Open points to confirm with Didit before production:

- **Which field carries the cédula number** for a Colombian cédula: `document_number` or
  `personal_number`. The adapter compares both (either matching is a match). Confirm with one real
  sandbox session.
- **The database validation's place in the decision.** The docs show `database_validations[]` with
  `match_type` and `status`; the per-entry shape inside a session decision is abridged in the docs.
  A missing array is read as "not performed" (no veto); an entry without a readable `match_type` is
  `inconclusive` and vetoes the approval.
- **`X-Signature` vs `X-Signature-V2`.** The docs describe `X-Signature` both as over the raw bytes
  and as over a sorted JSON dump; the adapter accepts either header, each as its own algorithm.
  Confirm with a «Try webhook» delivery.
- Decline reasons are inferred from which check is not Approved and from warning codes (`…READ…`,
  `BLUR`, `GLARE` → `document_unreadable`); the warning vocabulary is not fully documented.
- Didit's session link lasts at least an hour (`session_expiration_time` minimum); our own expiry
  is the same hour, and a later decision still settles the session.

## The documented alternative: Truora

Truora (truora.com, a Colombian company) offers the same kind of flow in its identity product:
document + selfie with a liveness check on a hosted web flow, webhooks, and checks against
Colombian official databases (Registraduría) for the cédula. It would be one more file here
(`truora.ts`: create the hosted flow with our session id as the reference, read its result back from
Truora's API, verify its webhook) and one more value of `IDENTITY_PROVIDER`; nothing else changes.
It is not implemented and its API was not reviewed for this build: read Truora's current docs before
writing it. Worth weighing if Libertario prefers a Colombian processor for the international-transfer
side of the data policy.

## Adding another provider

1. `newprovider.ts` beside the others: `create…Provider(config, { fetch })` returning an
   `IdentityProvider` named `^[a-z][a-z0-9_]{1,31}$`. Global `fetch` with `AbortSignal.timeout`;
   statuses through a `switch` (unknown → `pending`); webhooks verified against the raw body,
   timing-safe, with a timestamp window; `fetchDecision` reads the decision from its API.
2. Its environment in `env.ts` (`IdentityConfig`), a branch in `index.ts`, names only in
   `api/.env.example`.
3. Unit tests beside it with a stubbed `fetch`. No test ever calls a real provider.
4. Register `${PUBLIC_ORIGIN}/api/v1/identity/webhook/<name>` with the provider.
