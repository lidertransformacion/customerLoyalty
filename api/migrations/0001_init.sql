-- Brújula, migration 0001: the complete schema of the Monday pilot (2026-11-30).
--
-- Forward only. Once this file has run anywhere it is never edited: a change is a new
-- NNNN_*.sql file. The runner (api/src/db/migrate.ts) wraps each file in one transaction.
--
-- Conventions
--   * uuid primary keys (gen_random_uuid), bigint identity on the append-only books.
--   * every instant is timestamptz; business dates are date, in the store's time zone.
--   * money is integer COP; cerezas are integers.
--   * *_hmac and *_hash columns are bytea: HMAC-SHA256 / SHA-256 computed by the API with keys
--     that never enter the database. The full cedula is not stored anywhere.
--   * the books (cereza_ledger, consents, audit_log) only take new rows: triggers reject
--     UPDATE, DELETE and TRUNCATE. A correction is a new row.
--     KNOWN LIMIT (pilot): the API connects as the role that owns these tables, and an owner
--     can disable its own triggers. They stop application bugs, not a leaked DATABASE_URL.
--     Week 1: migrate as an owner role and run the service as a role without UPDATE, DELETE
--     or TRUNCATE on the books (see infra/README.md).

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- reference: stores, policies, feature flags
-- ---------------------------------------------------------------------------

CREATE TABLE stores (
  id                  text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  city                text NOT NULL DEFAULT 'Bogotá' CHECK (char_length(city) BETWEEN 1 AND 80),
  market              char(2) NOT NULL DEFAULT 'CO' CHECK (market ~ '^[A-Z]{2}$'),
  timezone            text NOT NULL DEFAULT 'America/Bogota',
  -- purchases can be registered here during the pilot
  pilot               boolean NOT NULL DEFAULT false,
  active              boolean NOT NULL DEFAULT true,
  sort_order          integer NOT NULL DEFAULT 0,
  -- pos.config id in Odoo, the key the reconciliation will join on later
  odoo_pos_config_id  integer UNIQUE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER stores_touch BEFORE UPDATE ON stores FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE policies (
  version          text PRIMARY KEY CHECK (version ~ '^[0-9A-Za-z._-]{1,32}$'),
  data_policy_url  text NOT NULL CHECK (data_policy_url ~ '^https://'),
  terms_url        text NOT NULL CHECK (terms_url ~ '^https://'),
  effective_from   timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX policies_effective ON policies (effective_from DESC);
-- a published version is never rewritten or removed: consents point at it
CREATE TRIGGER policies_append_only BEFORE UPDATE OR DELETE ON policies
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- staff
-- ---------------------------------------------------------------------------

CREATE TABLE staff_users (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- citext: unique whatever the case; the cast keeps what is stored lower case
  username               citext NOT NULL UNIQUE CHECK (username::text ~ '^[a-z0-9][a-z0-9._-]{2,31}$'),
  name                   text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  -- cashier, store_lead and admin are enforced; the other three are reserved
  role                   text NOT NULL CHECK (role IN ('cashier','store_lead','admin','marketing','support','analyst')),
  -- null until the person sets it with their one-time setup code
  password_hash          text,
  must_change_password   boolean NOT NULL DEFAULT false,
  setup_code_hash        bytea CHECK (setup_code_hash IS NULL OR octet_length(setup_code_hash) = 32),
  setup_code_expires_at  timestamptz,
  setup_code_attempts    smallint NOT NULL DEFAULT 0 CHECK (setup_code_attempts >= 0),
  -- the person's own cedula, as the same keyed hash members use: blocks crediting oneself
  cedula_hmac            bytea CHECK (cedula_hmac IS NULL OR octet_length(cedula_hmac) = 32),
  active                 boolean NOT NULL DEFAULT true,
  created_by             uuid REFERENCES staff_users(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  password_changed_at    timestamptz,
  last_login_at          timestamptz,
  deactivated_at         timestamptz,
  CHECK ((setup_code_hash IS NULL) = (setup_code_expires_at IS NULL))
);
CREATE TRIGGER staff_users_touch BEFORE UPDATE ON staff_users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE staff_stores (
  staff_id  uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  store_id  text NOT NULL REFERENCES stores(id),
  PRIMARY KEY (staff_id, store_id)
);
CREATE INDEX staff_stores_store ON staff_stores (store_id);

CREATE TABLE feature_flags (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  enabled     boolean NOT NULL,
  updated_by  uuid REFERENCES staff_users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invite_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- stored upper case; the API upper-cases what the guest types
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'),
  label       text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  max_uses    integer NOT NULL CHECK (max_uses > 0),
  uses        integer NOT NULL DEFAULT 0 CHECK (uses >= 0),
  expires_at  timestamptz,
  active      boolean NOT NULL DEFAULT true,
  -- the cohort's store: becomes the member's home store
  store_id    text REFERENCES stores(id),
  created_by  uuid REFERENCES staff_users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- the database refuses the use after the last one even if two sign-ups race
  CHECK (uses <= max_uses)
);
CREATE TRIGGER invite_codes_touch BEFORE UPDATE ON invite_codes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- members and credentials
-- ---------------------------------------------------------------------------

CREATE TABLE members (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market                    char(2) NOT NULL DEFAULT 'CO' CHECK (market ~ '^[A-Z]{2}$'),
  status                    text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  -- as typed at sign-up; nullable so a deletion can erase it
  name                      text CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 80),
  -- HMAC-SHA256(key, market|CC|digits). Login, uniqueness, and later Leal and provider matching.
  cedula_hmac               bytea NOT NULL CHECK (octet_length(cedula_hmac) = 32),
  cedula_last4              text CHECK (cedula_last4 IS NULL OR cedula_last4 ~ '^[0-9]{4}$'),
  password_hash             text NOT NULL,
  password_changed_at       timestamptz NOT NULL DEFAULT now(),
  -- cached balance. Only the ledger trigger may move it; it can never go below zero.
  cerezas                   integer NOT NULL DEFAULT 0 CHECK (cerezas >= 0),
  -- 0 registered, 1 cedula seen at the counter, 2 verified with a provider
  verification_level        smallint NOT NULL DEFAULT 0 CHECK (verification_level IN (0, 1, 2)),
  id_seen_at                timestamptz,
  id_seen_by                uuid REFERENCES staff_users(id),
  id_seen_store_id          text REFERENCES stores(id),
  control_group             boolean NOT NULL DEFAULT false,
  is_test                   boolean NOT NULL DEFAULT false,
  visits                    integer NOT NULL DEFAULT 0 CHECK (visits >= 0),
  last_purchase_at          timestamptz,
  home_store_id             text REFERENCES stores(id),
  locale                    text NOT NULL DEFAULT 'es' CHECK (locale IN ('es','en')),
  invite_code_id            uuid REFERENCES invite_codes(id),
  -- 24 hours after a counter password reset
  redemptions_frozen_until  timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  deleted_at                timestamptz,
  CHECK ((verification_level >= 1) = (id_seen_at IS NOT NULL) OR verification_level = 2),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
-- one account per cedula per country; numeric documents only on Monday
CREATE UNIQUE INDEX members_cedula_uq ON members (market, cedula_hmac) WHERE status <> 'deleted';
CREATE INDEX members_name_search ON members (lower(name) text_pattern_ops) WHERE status <> 'deleted';
CREATE INDEX members_created ON members (created_at);
CREATE TRIGGER members_touch BEFORE UPDATE ON members FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- The balance has one door. A direct UPDATE of members.cerezas is refused; the only way in
-- is a ledger row, whose AFTER INSERT trigger (below) moves the cached balance one trigger
-- level deeper.
CREATE FUNCTION members_guard_cerezas() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'members.cerezas changes only through cereza_ledger'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER members_cerezas_guard BEFORE UPDATE OF cerezas ON members
  FOR EACH ROW WHEN (OLD.cerezas IS DISTINCT FROM NEW.cerezas)
  EXECUTE FUNCTION members_guard_cerezas();
CREATE FUNCTION members_guard_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cerezas <> 0 THEN
    RAISE EXCEPTION 'a member starts at zero cerezas; the welcome is a ledger row'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER members_cerezas_start BEFORE INSERT ON members
  FOR EACH ROW EXECUTE FUNCTION members_guard_insert();

-- Stored unverified on Monday: nothing is sent yet. Kept to help recover an account later.
CREATE TABLE member_contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id    uuid NOT NULL REFERENCES members(id),
  kind         text NOT NULL CHECK (kind IN ('phone','email')),
  -- E.164 for a phone, lower case for an email
  value        text NOT NULL,
  verified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz,
  CHECK (
    (kind = 'phone' AND value ~ '^\+[1-9][0-9]{7,14}$') OR
    (kind = 'email' AND value = lower(value) AND char_length(value) <= 254
                    AND value ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
  )
);
CREATE UNIQUE INDEX member_contacts_one_live ON member_contacts (member_id, kind) WHERE removed_at IS NULL;

-- Opaque server-side sessions, for members and for staff. The cookie holds 32 random bytes;
-- the table holds only their SHA-256.
CREATE TABLE sessions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash           bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  subject_type         text NOT NULL CHECK (subject_type IN ('member','staff')),
  member_id            uuid REFERENCES members(id),
  staff_id             uuid REFERENCES staff_users(id),
  -- staff only: the store this session works at
  store_id             text REFERENCES stores(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  idle_expires_at      timestamptz NOT NULL,
  absolute_expires_at  timestamptz NOT NULL,
  revoked_at           timestamptz,
  revoked_reason       text,
  -- /24 or /64, never the full address
  ip_prefix            text,
  user_agent           text CHECK (user_agent IS NULL OR char_length(user_agent) <= 200),
  CHECK ((subject_type = 'member') = (member_id IS NOT NULL)),
  CHECK ((subject_type = 'staff') = (staff_id IS NOT NULL)),
  CHECK (subject_type = 'staff' OR store_id IS NULL),
  CHECK (idle_expires_at <= absolute_expires_at)
);
CREATE INDEX sessions_member_live ON sessions (member_id) WHERE revoked_at IS NULL AND member_id IS NOT NULL;
CREATE INDEX sessions_staff_live ON sessions (staff_id) WHERE revoked_at IS NULL AND staff_id IS NOT NULL;

-- A reset is a single-use code issued at the counter by a lead, never a temporary password.
CREATE TABLE password_resets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id     uuid NOT NULL REFERENCES members(id),
  code_hash     bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  issued_by     uuid NOT NULL REFERENCES staff_users(id),
  store_id      text REFERENCES stores(id),
  -- what the lead ticked: original document, photo matches, name matches
  checks        jsonb NOT NULL DEFAULT '{}',
  attempts      smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  cancelled_at  timestamptz,
  CHECK (used_at IS NULL OR cancelled_at IS NULL)
);
-- one open reset per member; issuing a new one cancels the old one first
CREATE UNIQUE INDEX password_resets_one_open ON password_resets (member_id)
  WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX password_resets_staff_day ON password_resets (issued_by, created_at);

-- Progressive delay per subject (a keyed hash of kind + cedula + network). Never a hard lock.
CREATE TABLE auth_throttle (
  subject_hash      bytea PRIMARY KEY CHECK (octet_length(subject_hash) = 32),
  kind              text NOT NULL,
  failures          integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  first_failure_at  timestamptz NOT NULL DEFAULT now(),
  last_failure_at   timestamptz NOT NULL DEFAULT now(),
  next_allowed_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_throttle_stale ON auth_throttle (last_failure_at);

-- ---------------------------------------------------------------------------
-- consents (append-only): one row per purpose, with policy version and time
-- ---------------------------------------------------------------------------

CREATE TABLE consents (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  member_id       uuid NOT NULL REFERENCES members(id),
  purpose         text NOT NULL CHECK (purpose IN (
                    'adult','data_treatment','terms',
                    'personalisation','marketing_whatsapp','marketing_email','marketing_sms')),
  granted         boolean NOT NULL,
  policy_version  text NOT NULL REFERENCES policies(version),
  source          text NOT NULL CHECK (source IN ('signup','settings','counter','admin')),
  session_id      uuid,
  ip_prefix       text,
  user_agent      text CHECK (user_agent IS NULL OR char_length(user_agent) <= 200),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consents_current ON consents (member_id, purpose, id DESC);
CREATE TRIGGER consents_append_only BEFORE UPDATE OR DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER consents_no_truncate BEFORE TRUNCATE ON consents
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- the answer in force for each purpose
CREATE VIEW member_consents_current AS
  SELECT DISTINCT ON (member_id, purpose)
         member_id, purpose, granted, policy_version, source, created_at
    FROM consents
   ORDER BY member_id, purpose, id DESC;

-- ---------------------------------------------------------------------------
-- purchases registered at the counter
-- ---------------------------------------------------------------------------

CREATE TABLE purchases (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id           uuid NOT NULL REFERENCES members(id),
  store_id            text NOT NULL REFERENCES stores(id),
  market              char(2) NOT NULL DEFAULT 'CO' CHECK (market ~ '^[A-Z]{2}$'),
  -- the store's local date when it was registered
  business_date       date NOT NULL,
  -- as typed, for the hand check against Odoo
  receipt_raw         text NOT NULL CHECK (char_length(receipt_raw) BETWEEN 1 AND 64),
  -- The whole order number as the API normalises it (normaliseReceiptRef in src/data/rules.ts):
  -- digits only, no leading zeros, so '36725-033-0118', '0367250330118' and
  -- 'Orden 36725-033-0118' are the same receipt. Never a partial number: 8 digits is the
  -- shortest whole Odoo reference (session-login-sequence) once its zero padding is gone.
  receipt_ref         text NOT NULL CHECK (receipt_ref ~ '^[1-9][0-9]{7,23}$'),
  -- printed total, tax included, tip excluded. The pilot cap (COP 300.000) is a program rule
  -- in src/data/rules.ts; this bound only keeps nonsense out.
  amount_cop          integer NOT NULL CHECK (amount_cop > 0 AND amount_cop <= 5000000),
  grain_amount_cop    integer NOT NULL DEFAULT 0 CHECK (grain_amount_cop >= 0 AND grain_amount_cop <= amount_cop),
  paid_with           text NOT NULL DEFAULT 'register' CHECK (paid_with IN ('register','balance')),
  source              text NOT NULL DEFAULT 'counter' CHECK (source IN ('counter','odoo_pos','app_order')),
  identified_by       text NOT NULL CHECK (identified_by IN ('qr','cedula')),
  status              text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  -- from the ticket: base + grain bonus + prepaid bonus
  cerezas_earned      integer NOT NULL DEFAULT 0 CHECK (cerezas_earned >= 0),
  stamp_bonus         integer NOT NULL DEFAULT 0 CHECK (stamp_bonus >= 0),
  stamps_earned       smallint NOT NULL DEFAULT 0 CHECK (stamps_earned >= 0),
  -- the cashier
  staff_id            uuid NOT NULL REFERENCES staff_users(id),
  -- made by the counter page when the form opens: a retry never credits twice
  idempotency_key     uuid NOT NULL UNIQUE,
  rule_version        integer NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  reversed_at         timestamptz,
  reversed_by         uuid REFERENCES staff_users(id),
  reversal_reason     text CHECK (reversal_reason IN ('wrong_amount','wrong_member','duplicate','refund','other')),
  reversal_note       text CHECK (reversal_note IS NULL OR char_length(reversal_note) <= 280),
  cerezas_reversed    integer CHECK (cerezas_reversed IS NULL OR cerezas_reversed >= 0),
  -- cerezas already spent that the reversal could not take back; never collected
  reversal_shortfall  integer CHECK (reversal_shortfall IS NULL OR reversal_shortfall >= 0),
  -- filled by the read-only reconciliation, later
  odoo_order_ref      text,
  reconciled_at       timestamptz,
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  CHECK ((status = 'reversed') = (reversed_by IS NOT NULL)),
  CHECK ((status = 'reversed') = (reversal_reason IS NOT NULL))
);
-- a receipt earns once per country while it stands; reversing it frees the number
CREATE UNIQUE INDEX purchases_receipt_uq ON purchases (market, receipt_ref) WHERE status = 'posted';
CREATE INDEX purchases_member ON purchases (member_id, created_at DESC);
CREATE INDEX purchases_member_day ON purchases (member_id, business_date) WHERE status = 'posted';
CREATE INDEX purchases_store_day ON purchases (store_id, business_date);
CREATE INDEX purchases_staff_day ON purchases (staff_id, business_date);

-- ---------------------------------------------------------------------------
-- stamps: the logbook
-- ---------------------------------------------------------------------------

CREATE TABLE stamps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id       uuid NOT NULL REFERENCES members(id),
  family          text NOT NULL CHECK (family IN ('profile','method','place','home','learn','welcome')),
  -- 'place:calle-93', 'welcome:1', 'profile:PAZ'
  stamp_key       text NOT NULL CHECK (char_length(stamp_key) BETWEEN 3 AND 80),
  label_args      jsonb NOT NULL DEFAULT '{}',
  store_id        text REFERENCES stores(id),
  purchase_id     uuid REFERENCES purchases(id),
  earned_at       timestamptz NOT NULL DEFAULT now(),
  -- earned_at + STAMP_MONTHS, computed by the shared rules
  fresh_until     timestamptz NOT NULL,
  revoked_at      timestamptz,
  revoked_reason  text,
  rule_version    integer NOT NULL,
  CHECK (fresh_until > earned_at),
  -- one live stamp per key per twelve months, enforced by the database
  EXCLUDE USING gist (member_id WITH =, stamp_key WITH =, tstzrange(earned_at, fresh_until) WITH &&)
    WHERE (revoked_at IS NULL)
);
CREATE INDEX stamps_member ON stamps (member_id, earned_at DESC);
CREATE INDEX stamps_purchase ON stamps (purchase_id) WHERE purchase_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- redemptions: a reward held by the member and handed over at the counter
-- ---------------------------------------------------------------------------

CREATE TABLE redemptions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id          uuid NOT NULL REFERENCES members(id),
  reward_id          text NOT NULL CHECK (reward_id IN ('cappuccino','invite','bagPaz')),
  cost               integer NOT NULL CHECK (cost > 0),
  status             text NOT NULL DEFAULT 'held' CHECK (status IN ('held','consumed','released','expired')),
  idempotency_key    uuid NOT NULL UNIQUE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  consumed_at        timestamptz,
  consumed_by        uuid REFERENCES staff_users(id),
  consumed_store_id  text REFERENCES stores(id),
  -- released by the member, or expired: the cerezas went back
  closed_at          timestamptz,
  rule_version       integer NOT NULL,
  CHECK (expires_at > created_at),
  CHECK ((status = 'consumed') = (consumed_at IS NOT NULL)),
  CHECK ((status = 'consumed') = (consumed_by IS NOT NULL)),
  CHECK ((status IN ('released','expired')) = (closed_at IS NOT NULL))
);
-- one reward waiting per member
CREATE UNIQUE INDEX redemptions_one_held ON redemptions (member_id) WHERE status = 'held';
CREATE INDEX redemptions_member ON redemptions (member_id, created_at DESC);
CREATE INDEX redemptions_store_day ON redemptions (consumed_store_id, consumed_at) WHERE status = 'consumed';

-- ---------------------------------------------------------------------------
-- cereza_ledger (append-only): every movement, with the balance it left
-- ---------------------------------------------------------------------------

CREATE TABLE cereza_ledger (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  member_id      uuid NOT NULL REFERENCES members(id),
  delta          integer NOT NULL CHECK (delta <> 0),
  balance_after  integer NOT NULL CHECK (balance_after >= 0),
  kind           text NOT NULL CHECK (kind IN (
                   'welcome','purchase','grain_bonus','prepaid_bonus','stamp_bonus',
                   'redemption','redemption_release','invitation','migration',
                   'adjustment','reversal','expiry')),
  -- what caused the row. Together with kind and seq it is unique: a source never posts twice.
  source_type    text NOT NULL CHECK (source_type IN (
                   'signup','purchase','stamp','redemption','adjustment','migration','expiry')),
  source_id      text NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 64),
  seq            smallint NOT NULL DEFAULT 0,
  purchase_id    uuid REFERENCES purchases(id),
  redemption_id  uuid REFERENCES redemptions(id),
  stamp_id       uuid REFERENCES stamps(id),
  store_id       text REFERENCES stores(id),
  actor_type     text NOT NULL CHECK (actor_type IN ('member','staff','system')),
  actor_id       uuid,
  -- keys the app renders with its own copy; never free text
  label_args     jsonb NOT NULL DEFAULT '{}',
  -- the reason typed for an adjustment; staff eyes only
  note           text CHECK (note IS NULL OR char_length(note) <= 280),
  rule_version   integer NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id, kind, seq),
  CHECK (kind <> 'adjustment' OR note IS NOT NULL)
);
CREATE INDEX cereza_ledger_member ON cereza_ledger (member_id, id DESC);
CREATE INDEX cereza_ledger_created ON cereza_ledger (created_at);
CREATE INDEX cereza_ledger_purchase ON cereza_ledger (purchase_id) WHERE purchase_id IS NOT NULL;

-- A ledger row must continue the balance exactly, and it moves the cached balance itself.
--
-- Two triggers on purpose. BEFORE INSERT locks the member row and checks the arithmetic, so two
-- writers can never both read the same balance. AFTER INSERT moves the cached balance. If the
-- move sat in the BEFORE trigger, an `INSERT ... ON CONFLICT DO NOTHING` that hits the unique
-- source key would skip the row but keep the move: a balance with no ledger row behind it.
-- An AFTER trigger fires only for a row that was really written.
--
-- FOR NO KEY UPDATE: strong enough to serialise writers of the balance, and it does not block
-- the foreign-key checks of unrelated inserts that reference the member (events, sessions).
CREATE FUNCTION cereza_ledger_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_balance integer;
BEGIN
  SELECT cerezas INTO current_balance FROM members WHERE id = NEW.member_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger row for unknown member %', NEW.member_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.balance_after <> current_balance + NEW.delta THEN
    RAISE EXCEPTION 'ledger out of step: balance % + delta % is not %',
      current_balance, NEW.delta, NEW.balance_after
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION cereza_ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE members SET cerezas = NEW.balance_after WHERE id = NEW.member_id;
  RETURN NULL;
END $$;
CREATE TRIGGER cereza_ledger_check BEFORE INSERT ON cereza_ledger
  FOR EACH ROW EXECUTE FUNCTION cereza_ledger_check();
CREATE TRIGGER cereza_ledger_apply AFTER INSERT ON cereza_ledger
  FOR EACH ROW EXECUTE FUNCTION cereza_ledger_apply();
CREATE TRIGGER cereza_ledger_append_only BEFORE UPDATE OR DELETE ON cereza_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER cereza_ledger_no_truncate BEFORE TRUNCATE ON cereza_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- campaigns: in-app messages (home card or sheet), v1
-- ---------------------------------------------------------------------------

CREATE TABLE campaigns (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- internal name, never shown to members
  name                        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  surface                     text NOT NULL CHECK (surface IN ('home_card','sheet')),
  status                      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','ended')),
  -- { "es": { kicker?, title, body, ctaLabel? }, "en"?: { ... } }
  content                     jsonb NOT NULL CHECK (content ? 'es'),
  -- an in-app route, never an outside link
  cta_route                   text CHECK (cta_route IS NULL OR cta_route ~ '^/[A-Za-z0-9/_-]*$'),
  image_key                   text,
  -- { levels?, storeIds?, minVerificationLevel?, joinedWithinDays? }; {} is everyone
  audience                    jsonb NOT NULL DEFAULT '{}',
  starts_at                   timestamptz,
  ends_at                     timestamptz,
  max_impressions_per_member  smallint NOT NULL DEFAULT 1 CHECK (max_impressions_per_member BETWEEN 1 AND 20),
  priority                    smallint NOT NULL DEFAULT 0,
  excludes_control            boolean NOT NULL DEFAULT true,
  created_by                  uuid REFERENCES staff_users(id),
  updated_by                  uuid REFERENCES staff_users(id),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX campaigns_live ON campaigns (priority DESC, created_at) WHERE status = 'active';
CREATE TRIGGER campaigns_touch BEFORE UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE campaign_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- made on the phone: a batch sent twice counts once
  event_id     uuid NOT NULL UNIQUE,
  campaign_id  uuid NOT NULL REFERENCES campaigns(id),
  member_id    uuid NOT NULL REFERENCES members(id),
  type         text NOT NULL CHECK (type IN ('shown','tapped','dismissed')),
  occurred_at  timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaign_events_cap ON campaign_events (member_id, campaign_id, type);
CREATE INDEX campaign_events_campaign ON campaign_events (campaign_id, type);

-- ---------------------------------------------------------------------------
-- personalisation inputs, captured only with the member's consent
-- ---------------------------------------------------------------------------

CREATE TABLE member_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id     uuid NOT NULL UNIQUE,
  member_id    uuid NOT NULL REFERENCES members(id),
  type         text NOT NULL CHECK (type IN (
                 'app_open','screen_view','section_open','item_view','search',
                 'pick_tap','add_to_order','reward_view','counter_open')),
  surface      text CHECK (surface IS NULL OR char_length(surface) <= 80),
  item_id      text CHECK (item_id IS NULL OR char_length(item_id) <= 80),
  section      text CHECK (section IS NULL OR char_length(section) <= 40),
  store_id     text,
  -- small flat extras; no personal data
  props        jsonb NOT NULL DEFAULT '{}' CHECK (pg_column_size(props) <= 2048),
  occurred_at  timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX member_events_member ON member_events (member_id, occurred_at DESC);

-- the three 20-second questions; one answer per question, replaced when asked again
CREATE TABLE taste_answers (
  member_id    uuid NOT NULL REFERENCES members(id),
  question     text NOT NULL CHECK (question IN ('coffee_style','flavour','pairing')),
  answer       text NOT NULL CHECK (answer ~ '^[a-z_]{1,32}$'),
  answered_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, question)
);

-- ---------------------------------------------------------------------------
-- audit_log (append-only): who did what. References only, never personal values.
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  actor_type   text NOT NULL CHECK (actor_type IN ('member','staff','system')),
  actor_id     uuid,
  actor_role   text,
  action       text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  target_type  text,
  target_id    text,
  store_id     text,
  request_id   text,
  ip_prefix    text,
  details      jsonb NOT NULL DEFAULT '{}',
  -- a failed sign-in has an actor type but nobody to name
  CHECK (actor_type <> 'system' OR actor_id IS NULL)
);
CREATE INDEX audit_log_at ON audit_log (at DESC);
CREATE INDEX audit_log_actor ON audit_log (actor_id, id DESC) WHERE actor_id IS NOT NULL;
CREATE INDEX audit_log_target ON audit_log (target_type, target_id, id DESC);
CREATE INDEX audit_log_action ON audit_log (action, id DESC);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- reference data every environment needs
-- ---------------------------------------------------------------------------

-- The switches of Monday 30 November 2026. Must equal FLAG_DEFAULTS in src/contract/flags.ts
-- (api/test/migration.test.ts compares them).
INSERT INTO feature_flags (key, enabled) VALUES
  ('signup_open', true),
  ('invite_required', true),
  ('earn_counter', true),
  ('redeem', true),
  ('events_capture', true),
  ('maintenance', false),
  ('courtesies', false),
  ('wallet', false),
  ('payments', false),
  ('table_order', false),
  ('identity_verification', false),
  ('leal_migration', false),
  ('campaigns', false),
  ('personalisation', false),
  ('taste_questions', false),
  ('feedback', false);

-- The four houses the app already knows (STORES in src/data/rules.ts). None is a pilot store
-- until an admin says so; the pilot store, if it is another one, is added from the panel.
INSERT INTO stores (id, name, city, sort_order) VALUES
  ('zona-g',   'Zona G',   'Bogotá', 10),
  ('calle-93', 'Calle 93', 'Bogotá', 20),
  ('calle-85', 'Calle 85', 'Bogotá', 30),
  ('usaquen',  'Usaquén',  'Bogotá', 40);
