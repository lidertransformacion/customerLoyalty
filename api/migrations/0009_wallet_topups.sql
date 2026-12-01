-- Brújula, migration 0009: the wallet, the member's prepaid balance in pesos, and its top-ups.
-- Forward only. Additive for a build written against 0008.
--
--   1. members.wallet_balance_cop: the balance in pesos (never cerezas). Like the cerezas it has
--      one door: a row in wallet_ledger, whose triggers check the arithmetic and move it.
--   2. topups: one attempt to load the wallet through a payment provider (PSE or a card on the
--      provider's own page). Its status only moves forward; the payer's document number and
--      email go to the provider and are never stored (at most the document's last four).
--   3. wallet_ledger: every movement of the balance, append-only. A top-up credits it at most once.
--   4. payment_events: every notice and poll answer of a provider, append-only, payload scrubbed.
--   5. grants for loyalty_service (0003).
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the balance in pesos, with one door
-- ---------------------------------------------------------------------------

-- WALLET_LIMITS.maxBalanceCop of src/contract/api.ts. A change of that limit is a new migration.
ALTER TABLE members
  ADD COLUMN wallet_balance_cop integer NOT NULL DEFAULT 0
    CONSTRAINT members_wallet_balance_range CHECK (wallet_balance_cop BETWEEN 0 AND 2000000);

CREATE FUNCTION members_guard_wallet() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'members.wallet_balance_cop changes only through wallet_ledger'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER members_wallet_guard BEFORE UPDATE OF wallet_balance_cop ON members
  FOR EACH ROW WHEN (OLD.wallet_balance_cop IS DISTINCT FROM NEW.wallet_balance_cop)
  EXECUTE FUNCTION members_guard_wallet();

CREATE FUNCTION members_guard_wallet_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.wallet_balance_cop <> 0 THEN
    RAISE EXCEPTION 'a member starts with an empty wallet; a top-up is a wallet_ledger row'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER members_wallet_start BEFORE INSERT ON members
  FOR EACH ROW EXECUTE FUNCTION members_guard_wallet_insert();

-- ---------------------------------------------------------------------------
-- 2. top-ups
-- ---------------------------------------------------------------------------

CREATE TABLE topups (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id             uuid NOT NULL REFERENCES members(id),
  -- shown to the member and to support; no 0/O, 1/I/L or U
  reference             text NOT NULL UNIQUE CHECK (reference ~ '^R-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$'),
  -- the API enforces WALLET_LIMITS; the database only refuses nonsense
  amount_cop            integer NOT NULL CHECK (amount_cop > 0 AND amount_cop <= 2000000),
  method                text NOT NULL CHECK (method IN ('pse', 'card')),
  status                text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'pending', 'approved', 'declined', 'expired', 'error')),
  -- the provider that holds it (`sandbox` in development)
  provider              text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  -- the provider's own id of the transaction, once it has one
  provider_ref          text CHECK (provider_ref IS NULL OR char_length(provider_ref) BETWEEN 1 AND 128),
  -- the provider's page the member was sent to (kept so a retried request gets the same answer)
  redirect_url          text CHECK (redirect_url IS NULL OR char_length(redirect_url) BETWEEN 1 AND 2048),
  -- PSE: the bank as the provider lists it
  bank_code             text CHECK (bank_code IS NULL OR char_length(bank_code) BETWEEN 1 AND 20),
  bank_name             text CHECK (bank_name IS NULL OR char_length(bank_name) BETWEEN 1 AND 120),
  -- PSE: the payer's document type and its last four, for support. Never the whole number.
  payer_document_type   text CHECK (payer_document_type IS NULL OR payer_document_type IN ('CC', 'CE', 'NIT', 'PP', 'TI')),
  payer_document_last4  text CHECK (payer_document_last4 IS NULL OR payer_document_last4 ~ '^[0-9A-Z]{1,4}$'),
  idempotency_key       uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  -- the last time the API asked the provider (polls are spaced a few seconds apart)
  last_checked_at       timestamptz,
  -- when it became approved, declined, expired or error
  settled_at            timestamptz,
  -- when the balance received it: once, never undone here (a refund is a new ledger row)
  credited_at           timestamptz,
  UNIQUE (member_id, idempotency_key),
  CONSTRAINT topups_settled_when_final CHECK ((status IN ('approved', 'declined', 'expired', 'error')) = (settled_at IS NOT NULL)),
  CONSTRAINT topups_credited_only_approved CHECK (credited_at IS NULL OR status = 'approved'),
  CONSTRAINT topups_pse_fields CHECK (method = 'pse' OR (bank_code IS NULL AND bank_name IS NULL AND payer_document_type IS NULL AND payer_document_last4 IS NULL)),
  -- at the provider means it has a page to send the member to (a hosted card checkout names the
  -- transaction only once it is paid, so provider_ref may still be null while pending)
  CONSTRAINT topups_redirect_when_pending CHECK (redirect_url IS NOT NULL OR status <> 'pending')
);
CREATE INDEX topups_member ON topups (member_id, created_at DESC);
-- a provider's id names one top-up
CREATE UNIQUE INDEX topups_provider_ref ON topups (provider, provider_ref) WHERE provider_ref IS NOT NULL;
-- one top-up in flight per member
CREATE UNIQUE INDEX topups_one_open ON topups (member_id) WHERE status IN ('created', 'pending');
CREATE INDEX topups_open ON topups (created_at) WHERE status IN ('created', 'pending');

-- What a top-up is never changes, and its status only moves forward:
--   created -> pending | error | expired, or straight to approved | declined when the provider's
--              notice arrives before our own record of the hand-over (a crash in between)
--   pending -> approved | declined | expired | error
--   expired -> approved   (the expiry is the server's guess; a late APPROVED from the provider means
--                          the money moved, and it wins)
CREATE FUNCTION topups_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.amount_cop <> OLD.amount_cop OR NEW.method <> OLD.method
     OR NEW.reference <> OLD.reference OR NEW.provider <> OLD.provider
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a top-up keeps its member, amount, method, reference, provider and key'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.provider_ref IS NOT NULL AND NEW.provider_ref IS DISTINCT FROM OLD.provider_ref THEN
    RAISE EXCEPTION 'a top-up keeps the provider id it was given' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.credited_at IS NOT NULL AND NEW.credited_at IS DISTINCT FROM OLD.credited_at THEN
    RAISE EXCEPTION 'a top-up is credited once' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'created' AND NEW.status IN ('pending', 'approved', 'declined', 'error', 'expired'))
    OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'declined', 'expired', 'error'))
    OR (OLD.status = 'expired' AND NEW.status = 'approved')
  ) THEN
    RAISE EXCEPTION 'a top-up cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER topups_guard BEFORE UPDATE ON topups FOR EACH ROW EXECUTE FUNCTION topups_guard();
CREATE TRIGGER topups_touch BEFORE UPDATE ON topups FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3. wallet_ledger (append-only): every movement of the pesos, with the balance it left
-- ---------------------------------------------------------------------------

CREATE TABLE wallet_ledger (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  member_id          uuid NOT NULL REFERENCES members(id),
  delta_cop          integer NOT NULL CHECK (delta_cop <> 0),
  balance_after_cop  integer NOT NULL CHECK (balance_after_cop BETWEEN 0 AND 2000000),
  kind               text NOT NULL CHECK (kind IN ('topup', 'spend', 'refund', 'adjustment')),
  -- what caused the row; with kind it is unique: a source never posts twice
  source_type        text NOT NULL CHECK (source_type IN ('topup', 'purchase', 'refund', 'adjustment')),
  source_id          text NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 64),
  topup_id           uuid REFERENCES topups(id),
  store_id           text REFERENCES stores(id),
  actor_type         text NOT NULL CHECK (actor_type IN ('member', 'staff', 'system')),
  actor_id           uuid,
  -- the reason typed for an adjustment; staff eyes only
  note               text CHECK (note IS NULL OR char_length(note) <= 280),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id, kind),
  CONSTRAINT wallet_ledger_topup_shape CHECK (kind <> 'topup' OR (delta_cop > 0 AND source_type = 'topup' AND topup_id IS NOT NULL AND source_id = topup_id::text)),
  CONSTRAINT wallet_ledger_spend_shape CHECK (kind <> 'spend' OR delta_cop < 0),
  CONSTRAINT wallet_ledger_adjustment_note CHECK (kind <> 'adjustment' OR note IS NOT NULL)
);
-- one top-up, one credit, whatever retries, re-deliveries or races happen
CREATE UNIQUE INDEX wallet_ledger_topup_once ON wallet_ledger (topup_id) WHERE kind = 'topup';
CREATE INDEX wallet_ledger_member ON wallet_ledger (member_id, id DESC);
CREATE INDEX wallet_ledger_created ON wallet_ledger (created_at);

-- Same two-trigger shape as cereza_ledger (0001): BEFORE INSERT locks the member and checks the
-- arithmetic; AFTER INSERT moves the cached balance, so a skipped row never moves it. A top-up
-- credit must also name an approved top-up of the same member for the same amount.
CREATE FUNCTION wallet_ledger_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_balance integer;
BEGIN
  SELECT wallet_balance_cop INTO current_balance FROM members WHERE id = NEW.member_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'wallet row for unknown member %', NEW.member_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.balance_after_cop <> current_balance + NEW.delta_cop THEN
    RAISE EXCEPTION 'wallet out of step: balance % + delta % is not %',
      current_balance, NEW.delta_cop, NEW.balance_after_cop
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'topup' THEN
    PERFORM 1 FROM topups
      WHERE id = NEW.topup_id AND member_id = NEW.member_id AND status = 'approved' AND amount_cop = NEW.delta_cop;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a top-up credit needs its approved top-up, same member, same amount'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION wallet_ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE members SET wallet_balance_cop = NEW.balance_after_cop WHERE id = NEW.member_id;
  RETURN NULL;
END $$;
CREATE TRIGGER wallet_ledger_check BEFORE INSERT ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION wallet_ledger_check();
CREATE TRIGGER wallet_ledger_apply AFTER INSERT ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION wallet_ledger_apply();
CREATE TRIGGER wallet_ledger_append_only BEFORE UPDATE OR DELETE ON wallet_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER wallet_ledger_no_truncate BEFORE TRUNCATE ON wallet_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 4. payment_events (append-only): what each provider said, and when
-- ---------------------------------------------------------------------------

CREATE TABLE payment_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- null when the notice names no top-up we know (logged anyway)
  topup_id      uuid REFERENCES topups(id),
  provider      text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  provider_ref  text CHECK (provider_ref IS NULL OR char_length(provider_ref) BETWEEN 1 AND 128),
  -- create: the answer to starting it · poll: asked by the API · webhook: the provider's notice ·
  -- sandbox: the member's decision in development · expiry: the server gave up waiting
  source        text NOT NULL CHECK (source IN ('create', 'poll', 'webhook', 'sandbox', 'expiry')),
  -- the provider's status, normalised; null when it said nothing readable
  status        text CHECK (status IS NULL OR status IN ('pending', 'approved', 'declined', 'expired', 'error')),
  -- webhooks only: did the signature check
  signature_ok  boolean,
  -- what the provider sent, with secrets and personal data removed by the API
  payload       jsonb NOT NULL DEFAULT '{}',
  received_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (source = 'webhook' OR signature_ok IS NULL)
);
CREATE INDEX payment_events_topup ON payment_events (topup_id, id DESC) WHERE topup_id IS NOT NULL;
CREATE INDEX payment_events_received ON payment_events (received_at);
CREATE TRIGGER payment_events_append_only BEFORE UPDATE OR DELETE ON payment_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER payment_events_no_truncate BEFORE TRUNCATE ON payment_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 5. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT ON wallet_ledger, payment_events TO loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON wallet_ledger, payment_events FROM loyalty_service;
GRANT SELECT, INSERT, UPDATE ON topups TO loyalty_service;
REVOKE DELETE, TRUNCATE ON topups FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;
