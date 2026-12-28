-- Brújula, migration 0018: an order paid from the phone with a card (schema 18).
-- Forward only. Additive for a build written against 0017: every old order reads as paid at the till.
--
-- The member who sends an order from the app may pay it there and then, with a card on the page of
-- the provider the wallet already uses (0009). The order is at the bar from the first second, with
-- its payment «pending»; once the provider approves it the bar hands it over without charging, and
-- if the provider declines (or nobody finishes) the till charges as always. No cerezas move here,
-- and no card data ever reaches this server: the card is typed on the provider's own page.
--
--   1. orders.payment: `till` (the default: at the counter, as always) or `card`. Chosen when the
--      order is sent and never changed after (orders_guard_identity). orders.payment_status: `none`
--      for a till order, else `pending` → `paid` | `failed`.
--   2. order_payments: one attempt to pay an order through the provider. The same shape as a
--      top-up (0009): a short reference (`P-` so a notice is told apart from a top-up's `R-`), the
--      provider's id, a status that only moves forward, at most one open per order.
--   3. payment_events (0009) also records what the provider said about an order payment:
--      order_payment_id, nullable, never together with topup_id.
--   4. grants for loyalty_service (0003): SELECT, INSERT, UPDATE on order_payments; never DELETE
--      nor TRUNCATE. payment_events keeps its grants (SELECT, INSERT).
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. how the order is paid, and where the card payment stands
-- ---------------------------------------------------------------------------

ALTER TABLE orders
  ADD COLUMN payment text NOT NULL DEFAULT 'till' CONSTRAINT orders_payment_check CHECK (payment IN ('till', 'card')),
  ADD COLUMN payment_status text NOT NULL DEFAULT 'none' CONSTRAINT orders_payment_status_check CHECK (payment_status IN ('none', 'pending', 'paid', 'failed'));
-- a till order has no card payment to follow; a card order always has one
ALTER TABLE orders ADD CONSTRAINT orders_payment_status_shape CHECK ((payment = 'till') = (payment_status = 'none'));

-- how the member chose to pay is part of what the order was sent with (0004, 0013); payment_status moves
CREATE OR REPLACE FUNCTION orders_guard_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.store_id <> OLD.store_id OR NEW.business_date <> OLD.business_date
     OR NEW.seq <> OLD.seq OR NEW.code <> OLD.code OR NEW.mode <> OLD.mode
     OR NEW.table_number IS DISTINCT FROM OLD.table_number OR NEW.total_cop <> OLD.total_cop
     OR NEW.pickup_at IS DISTINCT FROM OLD.pickup_at
     OR NEW.payment <> OLD.payment
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.request_hash <> OLD.request_hash OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an order keeps what it was sent with; only its status, payment status and printing change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 2. order_payments: one attempt to pay an order with a card at the provider
-- ---------------------------------------------------------------------------

CREATE TABLE order_payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL REFERENCES orders(id),
  -- the order's member, copied so a notice settles under the same lock an order is created under
  member_id        uuid NOT NULL REFERENCES members(id),
  -- the provider that holds it (`sandbox` in development)
  provider         text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  -- the provider's `reference`; same alphabet as a top-up's (no 0/O, 1/I/L or U), `P-` so the webhook tells them apart
  reference        text NOT NULL UNIQUE CHECK (reference ~ '^P-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$'),
  -- the provider's own id of the transaction, once it has one
  provider_ref     text CHECK (provider_ref IS NULL OR char_length(provider_ref) BETWEEN 1 AND 128),
  -- the order's total at menu price when the payment was started
  amount_cop       integer NOT NULL CHECK (amount_cop > 0 AND amount_cop <= 20000000),
  status           text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'pending', 'approved', 'declined', 'expired', 'error')),
  -- the provider's page the member was sent to (kept so asking again gets the same answer)
  redirect_url     text CHECK (redirect_url IS NULL OR char_length(redirect_url) BETWEEN 1 AND 2048),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- the last time the API asked the provider (polls are spaced a few seconds apart)
  last_checked_at  timestamptz,
  -- when it became approved, declined, expired or error
  settled_at       timestamptz,
  CONSTRAINT order_payments_settled_when_final CHECK ((status IN ('approved', 'declined', 'expired', 'error')) = (settled_at IS NOT NULL)),
  -- at the provider means it has a page to send the member to
  CONSTRAINT order_payments_redirect_when_pending CHECK (redirect_url IS NOT NULL OR status <> 'pending')
);
CREATE INDEX order_payments_order ON order_payments (order_id, created_at DESC);
CREATE INDEX order_payments_member ON order_payments (member_id, created_at DESC);
-- a provider's id names one payment
CREATE UNIQUE INDEX order_payments_provider_ref ON order_payments (provider, provider_ref) WHERE provider_ref IS NOT NULL;
-- at most one payment in flight per order
CREATE UNIQUE INDEX order_payments_one_open ON order_payments (order_id) WHERE status IN ('created', 'pending');
CREATE INDEX order_payments_open ON order_payments (created_at) WHERE status IN ('created', 'pending');

-- What a payment is never changes, and its status only moves forward (the same steps as a top-up, 0009):
--   created -> pending | approved | declined | expired | error
--   pending -> approved | declined | expired | error
--   expired -> approved   (the expiry is the server's guess; a late APPROVED means the money moved, and it wins)
CREATE FUNCTION order_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_id <> OLD.order_id OR NEW.member_id <> OLD.member_id OR NEW.amount_cop <> OLD.amount_cop
     OR NEW.reference <> OLD.reference OR NEW.provider <> OLD.provider OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an order payment keeps its order, member, amount, reference and provider'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.provider_ref IS NOT NULL AND NEW.provider_ref IS DISTINCT FROM OLD.provider_ref THEN
    RAISE EXCEPTION 'an order payment keeps the provider id it was given' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'created' AND NEW.status IN ('pending', 'approved', 'declined', 'expired', 'error'))
    OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'declined', 'expired', 'error'))
    OR (OLD.status = 'expired' AND NEW.status = 'approved')
  ) THEN
    RAISE EXCEPTION 'an order payment cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_payments_guard BEFORE UPDATE ON order_payments FOR EACH ROW EXECUTE FUNCTION order_payments_guard();
CREATE TRIGGER order_payments_touch BEFORE UPDATE ON order_payments FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
-- a payment is never removed: a failed one stays as the record of the attempt
CREATE TRIGGER order_payments_no_delete BEFORE DELETE ON order_payments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_payments_no_truncate BEFORE TRUNCATE ON order_payments FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 3. payment_events also speaks of order payments
-- ---------------------------------------------------------------------------

ALTER TABLE payment_events ADD COLUMN order_payment_id uuid REFERENCES order_payments(id);
-- a notice is about a top-up or about an order payment, never both (or about neither: an unknown one, logged anyway)
ALTER TABLE payment_events ADD CONSTRAINT payment_events_one_subject CHECK (topup_id IS NULL OR order_payment_id IS NULL);
CREATE INDEX payment_events_order_payment ON payment_events (order_payment_id, id DESC) WHERE order_payment_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON order_payments TO loyalty_service;
REVOKE DELETE, TRUNCATE ON order_payments FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;
