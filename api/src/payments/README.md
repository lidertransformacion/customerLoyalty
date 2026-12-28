# Payments: the seam between the wallet and a gateway

The wallet (schema 9, `modules/wallet`, `migrations/0009_wallet_topups.sql`) loads a member's
balance in pesos through a payment provider. Everything it knows about a provider is the
`PaymentProvider` interface in `types.ts`. A provider never touches the database: it answers, and
`modules/wallet/settle.ts` decides what that does to the money.

| File | What |
|---|---|
| `types.ts` | `PaymentProvider`, the normalised statuses, `PaymentProviderError` |
| `sandbox.ts` | development provider: no money, no network, the member decides |
| `wompi.ts` | Wompi (Bancolombia): PSE by API, cards on Wompi's Web Checkout, signed events |
| `scrub.ts` | what is kept of a provider's answer in `payment_events.payload` |
| `index.ts` | `createPaymentProvider(env)`: picks one from `PAYMENTS_PROVIDER` |

## Choosing the provider

`PAYMENTS_PROVIDER` in `api/.env` (Secrets Manager / task definition on AWS):

| Value | Behaviour |
|---|---|
| empty | none: `GET /me/wallet` says `topupsEnabled: false`; starting a top-up is `403 feature_off` (`details.flag: "payments"`) |
| `sandbox` | development only (the API refuses to start with it in production). Starting a top-up sends the member to the app page `/home/recargar/sandbox?topup=<id>`, which calls `POST /me/wallet/topups/:id/sandbox` with `approved` or `declined`. No webhooks. |
| `wompi` | Wompi, with `WOMPI_ENV` and the four keys below |

The `payments` flag (admin panel) must also be on for anyone to start a top-up; `wallet` shows the
wallet. Both are off by default, and stay off until the legal question is answered (a rechargeable
stored balance may count as taking deposits in Colombia). The webhook has no flag: money that
already moved settles even with `payments` off.

## Rules every provider keeps

- **No card data ever reaches our server.** A card is typed on the provider's own page.
- The PSE payer's document number and email go to the provider and nowhere else: not stored (only
  the document type and its last four, for support), not audited, not logged.
- Statuses are normalised to `pending | approved | declined | expired | error`.
- An APPROVED carries the amount charged (`amountCop`); the wallet credits only when it equals the
  top-up's amount, and only once (`wallet_ledger_topup_once` in the database).
- Errors are `PaymentProviderError` whose message names the call and the HTTP status only: a
  provider's error body can echo what was sent to it.

## The money path

1. `POST /me/wallet/topups` (idempotent) checks `WALLET_LIMITS`, saves the top-up `created`,
   calls `createPse` / `createCardCheckout` OUTSIDE the transaction, then marks it `pending` with
   the provider's id (if any) and the page to send the member to. A provider failure leaves it
   `error` (no money).
2. The member pays on the provider's page and is sent back to
   `${PUBLIC_ORIGIN}/home/recargar/<topupId>` (the `returnUrl`; the web app owns that page and polls
   `GET /me/wallet/topups/:id`).
3. The status arrives by webhook (`POST /api/v1/payments/webhook/<provider>`) or by poll
   (`GET /me/wallet/topups/:id` asks `fetchStatus` at most every 5 s). Both go through
   `settleTopup`, under the member's lock: APPROVED credits once; DECLINED / ERROR / EXPIRED move
   nothing. Every notice and poll answer is a `payment_events` row (scrubbed).
4. A top-up still open 60 minutes after it started is expired on the next read, after one last
   poll. A later APPROVED from the provider still credits it (the money moved).

### An order paid from the phone (schema 18)

The same seam carries an order's card payment (`api/src/modules/orders/payments.ts`, migration
0018): `POST /me/orders/:id/pay` saves an `order_payments` row (`P-XXXXXX` reference, same alphabet
as a top-up's `R-`), calls `createCardCheckout` with it as the `topup` argument (only id, reference
and amount are read; `sandboxPage` tells the sandbox which app page to show), and sends the member
back to `${PUBLIC_ORIGIN}/pedidos/<orderId>/pago`. The webhook tells the two apart by the reference's
prefix (or by the provider's id) and settles through `settleOrderPayment`: APPROVED marks the order
`paid`; DECLINED / ERROR / EXPIRED (30 minutes) mark it `failed` and the till charges as always. No
wallet money moves. Every provider answer is a `payment_events` row with `order_payment_id`.

## Wompi: what Libertario needs

Built from docs.wompi.co/docs/colombia (read 2026-12-01). Before going live, someone at Libertario:

1. Opens a Wompi Colombia merchant account (comercios.wompi.co) for the legal entity that will hold
   the balance, and completes Wompi's onboarding (PSE and cards enabled).
2. From the dashboard, «Desarrolladores» / «Mi cuenta» → «Secretos para integración técnica»,
   copies four values per environment:
   - `WOMPI_PUBLIC_KEY` (`pub_test_…` / `pub_prod_…`)
   - `WOMPI_PRIVATE_KEY` (`prv_test_…` / `prv_prod_…`)
   - `WOMPI_EVENTS_SECRET` (`test_events_…` / `prod_events_…`)
   - `WOMPI_INTEGRITY_SECRET` (`test_integrity_…` / `prod_integrity_…`)

   Locally they go in `api/.env` (git-ignored); on AWS in Secrets Manager (`loyalty/prod/app`).
   Never in the repository, the browser bundle or a log. The API checks each key's prefix against
   `WOMPI_ENV` and refuses `WOMPI_ENV=sandbox` in production.
3. Registers the events URL in the dashboard, per environment:
   `${PUBLIC_ORIGIN}/api/v1/payments/webhook/wompi`
   (e.g. `https://brujula.libertariocoffee.com/api/v1/payments/webhook/wompi`). The route answers
   200 to every correctly signed event, 401 to a bad checksum. Wompi retries non-200 deliveries
   after 30 min, 3 h and 24 h; the poll covers the gap.
4. Sets `PAYMENTS_PROVIDER=wompi`, `WOMPI_ENV=sandbox` first, tries the sandbox test data (PSE bank
   code `1` approves, `2` declines; card `4242 4242 4242 4242` approves, `4111 1111 1111 1111`
   declines), then the production keys with `WOMPI_ENV=production`.

How the adapter talks to Wompi:

| Step | Call |
|---|---|
| PSE banks | `GET /pse/financial_institutions`, `Authorization: Bearer <public key>` (cached 5 min) |
| Acceptance tokens | `GET /merchants/info`, header `x-merchant-public-key` (the old `/merchants/{key}` is retired 31-Oct-2026) |
| Start PSE | `POST /transactions`, private key: `acceptance_token`, `accept_personal_auth`, `amount_in_cents`, `currency: COP`, `customer_email`, `reference` (our `R-XXXXXX`), `redirect_url`, `payment_method { type: PSE, user_type 0/1, user_legal_id_type, user_legal_id, financial_institution_code, payment_description }`, `customer_data.full_name`; then `GET /transactions/{id}` up to 8 times, 750 ms apart, for `payment_method.extra.async_payment_url` (the bank) |
| Start card | redirect to `https://checkout.wompi.co/p/?public-key&currency&amount-in-cents&reference&signature:integrity&redirect-url`, `signature:integrity = SHA256(reference + amount_in_cents + currency + integrity secret)` |
| Status | `GET /transactions/{id}`, or `GET /transactions?reference=…` while the id is unknown (card checkout), private key |
| Events | `transaction.updated`; checksum = SHA256(values of `signature.properties` from `data`, in order + `timestamp` + events secret), timing-safe against `signature.checksum` (or the `X-Event-Checksum` header; if both come they must agree). APPROVED → approved, DECLINED / VOIDED → declined, ERROR → error, PENDING → pending |

Open points to confirm with Wompi before production:

- **Acceptance of Wompi's terms.** Wompi requires the payer to accept its policy and personal-data
  authorisation (the two `permalink`s of `/merchants/info`) before an API transaction. The card
  checkout shows them on Wompi's page; for PSE by API the app must show both links and get explicit
  acceptance. The contract has no field for that yet (`CreateTopupRequest`, `WalletView`): add it
  before switching PSE on in production, or send PSE through the Web Checkout too.
- Wompi lists `CC` and `NIT` for PSE's `user_legal_id_type`; the contract also allows `CE`, `PP`,
  `TI`. Wompi decides; a refusal leaves the top-up `error`.
- The PSE docs also name the payer's phone as required; the contract does not collect it.
- The worked checksum example of «Eventos» prints a hash that does not come out of the string it
  shows; the adapter follows the documented algorithm. Confirm with one real sandbox event.

## Adding another gateway

1. `newgateway.ts` beside the others: a `create…Provider(config, { fetch })` returning a
   `PaymentProvider` named `^[a-z][a-z0-9_]{1,31}$`. Use the global `fetch` with
   `AbortSignal.timeout`, map its statuses with a `switch` (unknown → `pending`), and verify webhooks
   against the raw body, timing-safe.
2. Its environment in `env.ts` (`PaymentsConfig`), refusing test keys in production, and a branch
   in `index.ts`. Names only in `api/.env.example`.
3. Unit tests beside it with a stubbed `fetch` and the provider's own signature examples. No test
   ever calls a real gateway.
4. Register `${PUBLIC_ORIGIN}/api/v1/payments/webhook/<name>` with the gateway.

Nothing else changes: the wallet module, the books and the app work the same.
