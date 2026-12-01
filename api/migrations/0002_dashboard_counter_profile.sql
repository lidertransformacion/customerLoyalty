-- Brújula, migration 0002: admin dashboard, counter search and redemption at the till,
-- optional profile details. Forward only. Additive: a build written against 0001 keeps working on it.
--
-- Applies to a database with rows: every new column is nullable or defaulted, and every new check
-- holds for the rows 0001 left. The runner wraps this file in one transaction.

-- Both are trusted extensions (like citext in 0001): the owner of the database can create them
-- without being a superuser.
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm  WITH SCHEMA public;

-- One spelling for searching a name: lower case, no accents, and everything that is not a letter or
-- a digit (hyphens, apostrophes, dots) turned into one space, so "Ana-María" is found by "maria".
-- unaccent() is only STABLE; pinned to its dictionary it can be declared IMMUTABLE and indexed.
CREATE FUNCTION lbt_fold(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT btrim(regexp_replace(lower(public.unaccent('public.unaccent'::regdictionary, $1)), '[^a-z0-9]+', ' ', 'g')) $$;

-- ---------------------------------------------------------------------------
-- members: name search and the optional details
-- ---------------------------------------------------------------------------

ALTER TABLE members
  -- leading space: '% lau%' is "a word that starts with lau", and still uses the trigram index
  ADD COLUMN name_folded text GENERATED ALWAYS AS (' ' || lbt_fold(name)) STORED,
  ADD COLUMN gender text CHECK (gender IS NULL OR gender IN ('woman','man','non_binary','other')),
  ADD COLUMN birth_year smallint CHECK (birth_year IS NULL OR birth_year BETWEEN 1900 AND 2100),
  -- answered or dismissed once: the app stops asking. Not an answer.
  ADD COLUMN demographics_asked_at timestamptz,
  -- a deleted account keeps no personal detail
  ADD CONSTRAINT members_deleted_no_details
    CHECK (status <> 'deleted' OR (gender IS NULL AND birth_year IS NULL));

CREATE INDEX members_name_folded_trgm ON members USING gin (name_folded gin_trgm_ops) WHERE status <> 'deleted';
CREATE INDEX members_home_store ON members (home_store_id) WHERE status <> 'deleted';
CREATE INDEX member_contacts_email_live ON member_contacts (value) WHERE kind = 'email' AND removed_at IS NULL;

-- ---------------------------------------------------------------------------
-- consents: the purpose of the optional details
-- ---------------------------------------------------------------------------

-- The inline check of 0001 is found by what it checks, not by a guessed name.
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'consents'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%purpose%';
  EXECUTE format('ALTER TABLE consents DROP CONSTRAINT %I', c);
END $$;
ALTER TABLE consents ADD CONSTRAINT consents_purpose_check CHECK (purpose IN (
  'adult','data_treatment','terms',
  'personalisation','marketing_whatsapp','marketing_email','marketing_sms',
  'demographics'));

-- ---------------------------------------------------------------------------
-- what a reward is worth in pesos (append-only; the newest row is in force)
-- ---------------------------------------------------------------------------

CREATE TABLE reward_values (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reward_id       text NOT NULL CHECK (reward_id IN ('cappuccino','invite','bagPaz')),
  menu_price_cop  integer NOT NULL CHECK (menu_price_cop > 0 AND menu_price_cop <= 5000000),
  cost_cop        integer CHECK (cost_cop IS NULL OR cost_cop >= 0),
  note            text CHECK (note IS NULL OR char_length(note) <= 280),
  -- null: the seed below, which nobody confirmed. The panel prints "provisional".
  set_by          uuid REFERENCES staff_users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reward_values_newest ON reward_values (reward_id, id DESC);
CREATE TRIGGER reward_values_append_only BEFORE UPDATE OR DELETE ON reward_values
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER reward_values_no_truncate BEFORE TRUNCATE ON reward_values
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE VIEW reward_values_current AS
  SELECT DISTINCT ON (reward_id) reward_id, menu_price_cop, cost_cop, set_by, created_at
    FROM reward_values ORDER BY reward_id, id DESC;

-- Printed prices of the Colombian menu on 2026-11-30, tax included. Cost: unknown until finance types it.
INSERT INTO reward_values (reward_id, menu_price_cop, note) VALUES
  ('cappuccino', 12500, 'Cappuccino blend, carta CO'),
  ('invite',     12500, 'Cappuccino blend, carta CO'),
  ('bagPaz',     44100, 'PAZ 340 g, carta CO');

-- ---------------------------------------------------------------------------
-- redemptions: started at the till, proved by the QR, valued in pesos, voidable
-- ---------------------------------------------------------------------------

ALTER TABLE redemptions
  ADD COLUMN initiated_by   text NOT NULL DEFAULT 'member' CHECK (initiated_by IN ('member','counter')),
  -- first 16 bytes of SHA-256 of the member's QR as read at the till
  ADD COLUMN presence_proof bytea CHECK (presence_proof IS NULL OR octet_length(presence_proof) = 16),
  ADD COLUMN presence_input text CHECK (presence_input IS NULL OR presence_input IN ('camera','keyboard')),
  ADD COLUMN value_cop      integer CHECK (value_cop IS NULL OR value_cop >= 0),
  ADD COLUMN cost_cop       integer CHECK (cost_cop IS NULL OR cost_cop >= 0),
  ADD COLUMN voided_at      timestamptz,
  ADD COLUMN voided_by      uuid REFERENCES staff_users(id),
  ADD COLUMN void_reason    text CHECK (void_reason IS NULL OR void_reason IN ('wrong_reward','wrong_member','not_delivered','other')),
  ADD COLUMN void_note      text CHECK (void_note IS NULL OR char_length(void_note) <= 280),
  ADD CONSTRAINT redemptions_counter_shape
    CHECK ((initiated_by = 'counter') = (presence_proof IS NOT NULL)
       AND (initiated_by = 'counter') = (presence_input IS NOT NULL)
       AND (initiated_by = 'member' OR status = 'consumed')),
  ADD CONSTRAINT redemptions_void_shape
    CHECK ((voided_at IS NULL) = (voided_by IS NULL)
       AND (voided_at IS NULL) = (void_reason IS NULL)
       AND (voided_at IS NULL OR status = 'consumed'));
-- one code, one reward
CREATE UNIQUE INDEX redemptions_presence_uq ON redemptions (presence_proof) WHERE presence_proof IS NOT NULL;
CREATE INDEX redemptions_consumed_at ON redemptions (consumed_at) WHERE status = 'consumed';

-- the rows 0001 left take the seed's value, so history has a peso figure from the first day
UPDATE redemptions r
   SET value_cop = v.menu_price_cop, cost_cop = v.cost_cop
  FROM reward_values_current v
 WHERE v.reward_id = r.reward_id AND r.value_cop IS NULL;

-- ---------------------------------------------------------------------------
-- analytics
-- ---------------------------------------------------------------------------

-- A visit day: ONE row per member and business date, however many purchases or stores.
CREATE VIEW analytics_visit_days AS
  SELECT p.member_id, p.business_date,
         count(*)::integer AS purchases, sum(p.amount_cop)::bigint AS amount_cop,
         -- the store of the day's first purchase: where a first visit "started"
         (array_agg(p.store_id ORDER BY p.created_at, p.id))[1] AS first_store_id
    FROM purchases p JOIN members m ON m.id = p.member_id
   WHERE p.status = 'posted' AND m.is_test = false
   GROUP BY p.member_id, p.business_date;

-- The same, per store: only for numbers that are about one store.
CREATE VIEW analytics_store_visit_days AS
  SELECT p.member_id, p.store_id, p.business_date,
         count(*)::integer AS purchases, sum(p.amount_cop)::bigint AS amount_cop
    FROM purchases p JOIN members m ON m.id = p.member_id
   WHERE p.status = 'posted' AND m.is_test = false
   GROUP BY p.member_id, p.store_id, p.business_date;

CREATE INDEX purchases_posted_day ON purchases (business_date, member_id)
  INCLUDE (store_id, amount_cop) WHERE status = 'posted';
-- the counter and export throttles are counted from the audit log itself
CREATE INDEX audit_log_actor_action_at ON audit_log (actor_id, action, at DESC) WHERE actor_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- reference data: the three new switches (FLAG_DEFAULTS in src/contract/flags.ts).
-- profile_details is on: the details are optional and the member decides (owner, 30-Nov-2026).
-- ---------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled) VALUES
  ('counter_search', true), ('counter_redeem', true), ('profile_details', true)
ON CONFLICT (key) DO NOTHING;
