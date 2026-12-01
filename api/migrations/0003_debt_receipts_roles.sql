-- Brújula, migration 0003: the 30-Nov security review. Forward only. Additive for a build written
-- against 0002, except where the review asked the database to say no.
--
--   1. member debt: a reversal that comes up short records the shortfall as debt, in the same
--      ledger row; every later credit pays it first (`debt_repayment` rows). The books keep
--      reconciling: sum(delta) = cerezas, sum(debt_delta) = debt, and while debt > 0 the balance is 0.
--   2. receipts: the Odoo order reference padded to 5-3-4 (12 digits); a receipt reversed with a
--      shortfall is burnt and never earns again.
--   3. the switch `grain_at_counter` (off).
--   4. the service role: `loyalty_service` may read and write what the API needs, never rewrite the
--      books, never own or alter a table. Migrations keep running as the owner.
--
-- Applies to a database with rows. The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. member debt
-- ---------------------------------------------------------------------------

ALTER TABLE members ADD COLUMN debt integer NOT NULL DEFAULT 0 CHECK (debt >= 0);

-- Like the balance, the debt has one door: a ledger row.
CREATE FUNCTION members_guard_debt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'members.debt changes only through cereza_ledger'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER members_debt_guard BEFORE UPDATE OF debt ON members
  FOR EACH ROW WHEN (OLD.debt IS DISTINCT FROM NEW.debt)
  EXECUTE FUNCTION members_guard_debt();

CREATE OR REPLACE FUNCTION members_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cerezas <> 0 OR NEW.debt <> 0 THEN
    RAISE EXCEPTION 'a member starts at zero cerezas and zero debt; the welcome is a ledger row'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- Somebody who owes cerezas has none: a credit pays the debt before it reaches the balance. Checked
-- at commit, because a credit and the repayment that follows it are two rows of one transaction.
CREATE FUNCTION members_check_debt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_cerezas integer;
  current_debt integer;
BEGIN
  SELECT cerezas, debt INTO current_cerezas, current_debt FROM members WHERE id = NEW.id;
  IF FOUND AND current_debt > 0 AND current_cerezas > 0 THEN
    RAISE EXCEPTION 'member % owes % cerezas and holds %: a credit pays the debt first', NEW.id, current_debt, current_cerezas
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER members_debt_or_balance AFTER INSERT OR UPDATE OF cerezas, debt ON members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION members_check_debt();

-- The ledger carries the debt beside the balance. Rows written before 0003 owe nothing.
ALTER TABLE cereza_ledger
  ADD COLUMN debt_delta integer NOT NULL DEFAULT 0,
  ADD COLUMN debt_after integer NOT NULL DEFAULT 0 CHECK (debt_after >= 0);

-- 0001's inline checks are found by what they check, not by a guessed name.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'cereza_ledger'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) = 'CHECK ((delta <> 0))';
  EXECUTE format('ALTER TABLE cereza_ledger DROP CONSTRAINT %I', c);
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'cereza_ledger'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%''welcome''%';
  EXECUTE format('ALTER TABLE cereza_ledger DROP CONSTRAINT %I', c);
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'cereza_ledger'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%''signup''%';
  EXECUTE format('ALTER TABLE cereza_ledger DROP CONSTRAINT %I', c);
END $$;

ALTER TABLE cereza_ledger
  -- a row moves the balance, the debt, or both
  ADD CONSTRAINT cereza_ledger_moves CHECK (delta <> 0 OR debt_delta <> 0),
  ADD CONSTRAINT cereza_ledger_kind_check CHECK (kind IN (
    'welcome','purchase','grain_bonus','prepaid_bonus','stamp_bonus',
    'redemption','redemption_release','invitation','migration',
    'adjustment','reversal','expiry','debt_repayment')),
  -- a repayment's source is the credit row it pays from
  ADD CONSTRAINT cereza_ledger_source_type_check CHECK (source_type IN (
    'signup','purchase','stamp','redemption','adjustment','migration','expiry','ledger')),
  -- debt only grows by a reversal that came up short, and only shrinks by a repayment
  ADD CONSTRAINT cereza_ledger_debt_shape CHECK (
    (debt_delta = 0 OR kind = 'reversal' OR kind = 'debt_repayment')
    AND (kind <> 'reversal' OR (delta <= 0 AND debt_delta >= 0))
    AND (kind <> 'debt_repayment' OR (delta < 0 AND debt_delta = delta AND source_type = 'ledger')));

CREATE OR REPLACE FUNCTION cereza_ledger_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_balance integer;
  current_debt integer;
BEGIN
  SELECT cerezas, debt INTO current_balance, current_debt FROM members WHERE id = NEW.member_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger row for unknown member %', NEW.member_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.balance_after <> current_balance + NEW.delta THEN
    RAISE EXCEPTION 'ledger out of step: balance % + delta % is not %',
      current_balance, NEW.delta, NEW.balance_after
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.debt_after <> current_debt + NEW.debt_delta THEN
    RAISE EXCEPTION 'ledger out of step: debt % + % is not %',
      current_debt, NEW.debt_delta, NEW.debt_after
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION cereza_ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE members SET cerezas = NEW.balance_after, debt = NEW.debt_after WHERE id = NEW.member_id;
  RETURN NULL;
END $$;

CREATE INDEX members_owing ON members (id) WHERE debt > 0;

-- ---------------------------------------------------------------------------
-- 2. receipts
-- ---------------------------------------------------------------------------

-- New rows: the Odoo reference padded to 5-3-4. Rows from 0001/0002 keep their old spelling.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'purchases'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%receipt_ref ~%';
  EXECUTE format('ALTER TABLE purchases DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE purchases
  ADD CONSTRAINT purchases_receipt_ref_check CHECK (receipt_ref ~ '^[0-9]{12}$' OR receipt_ref ~ '^[1-9][0-9]{7,23}$'),
  -- reversed with a shortfall: the receipt is spent for good
  ADD COLUMN receipt_burnt boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT purchases_burnt_shape CHECK (NOT receipt_burnt OR status = 'reversed');

-- Reversals that came up short before 0003 burn their receipt too (one row per receipt, and only
-- where the number was not registered again since: that one stays as it is).
UPDATE purchases p SET receipt_burnt = true
 WHERE p.id IN (SELECT DISTINCT ON (market, receipt_ref) id FROM purchases
                 WHERE status = 'reversed' AND coalesce(reversal_shortfall, 0) > 0
                 ORDER BY market, receipt_ref, reversed_at)
   AND NOT EXISTS (SELECT 1 FROM purchases q WHERE q.market = p.market AND q.receipt_ref = p.receipt_ref AND q.status = 'posted');

-- A receipt earns once per country while it stands, and never again once it is burnt.
DROP INDEX purchases_receipt_uq;
CREATE UNIQUE INDEX purchases_receipt_uq ON purchases (market, receipt_ref) WHERE status = 'posted' OR receipt_burnt;

-- ---------------------------------------------------------------------------
-- 3. the switch of the beans at the counter (FLAG_DEFAULTS in src/contract/flags.ts)
-- ---------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled) VALUES ('grain_at_counter', false) ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. the service role
-- ---------------------------------------------------------------------------

-- A group without login. The API's login role (loyalty_api on AWS and locally) is a member of it;
-- the bootstrap creates both (infra/cfn/10-data.yaml, api/db-init/01-roles.sql). It is created
-- here too when the migrating role may, so a fresh database (the tests) needs no other step.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loyalty_service') THEN
    BEGIN
      CREATE ROLE loyalty_service NOLOGIN;
    EXCEPTION
      WHEN duplicate_object OR unique_violation THEN NULL; -- another migration made it a moment ago
      WHEN insufficient_privilege THEN
        RAISE EXCEPTION 'role loyalty_service does not exist and % may not create it: run the database bootstrap first (infra/README.md, section 13)', current_user;
    END;
  END IF;
END $$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO loyalty_service', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO loyalty_service;

-- Everything the API reads and writes; then the books lose UPDATE, DELETE and TRUNCATE.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON cereza_ledger, consents, audit_log, policies, reward_values FROM loyalty_service;
-- the migrations' own record: read by /api/health/ready, written by the owner only
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON schema_migrations FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;

-- Tables and sequences of later migrations, made by this same owner, start with the same grants.
-- A later migration that adds an append-only table revokes UPDATE, DELETE and TRUNCATE on it, as above.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO loyalty_service;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO loyalty_service;
