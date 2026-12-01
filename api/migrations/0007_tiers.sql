-- Brújula, migration 0007: the cards (Café, Plata, Oro, Negra).
-- Forward only. Additive for a build written against 0006.
--
--   1. tier_configs + tier_config_levels: the rules of the cards (window, grace, thresholds,
--      multipliers, perks), versioned and append-only: a change is a new version, audited.
--      Version 1 is the owner's proposal of 30-Nov-2026 (src/data/rules.ts DEFAULT_TIER_RULES).
--   2. member_tiers: the card each member holds, since when, the grace while below it, and when
--      it was last evaluated. One row per member, made by a trigger when the member is created.
--   3. tier_history: every change of card or grace, with the window it was judged on. Append-only.
--   4. purchases.tier and purchases.tier_bonus: the card held when the purchase was registered
--      and the extra cerezas it paid (the ledger row `tier_bonus`).
--   5. cereza_ledger.kind gains 'tier_bonus'.
--   6. Every existing member starts at Café; the API evaluates each once at boot (and daily).
--   7. grants for loyalty_service (0003).
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the rules, versioned
-- ---------------------------------------------------------------------------

CREATE TABLE tier_configs (
  version      integer PRIMARY KEY CHECK (version >= 1),
  window_days  integer NOT NULL CHECK (window_days BETWEEN 28 AND 365),
  grace_days   integer NOT NULL CHECK (grace_days BETWEEN 0 AND 120),
  -- still a proposal the owner reviews (the panel says so)
  proposal     boolean NOT NULL DEFAULT false,
  note         text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 280),
  created_by   uuid REFERENCES staff_users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tier_configs_append_only BEFORE UPDATE OR DELETE ON tier_configs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER tier_configs_no_truncate BEFORE TRUNCATE ON tier_configs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TABLE tier_config_levels (
  version              integer NOT NULL REFERENCES tier_configs(version),
  tier                 text NOT NULL CHECK (tier IN ('cafe', 'plata', 'oro', 'negra')),
  min_visits           integer NOT NULL CHECK (min_visits BETWEEN 0 AND 366),
  min_spend_cop        integer NOT NULL CHECK (min_spend_cop BETWEEN 0 AND 100000000),
  min_stores           integer NOT NULL CHECK (min_stores BETWEEN 0 AND 20),
  multiplier_permille  integer NOT NULL CHECK (multiplier_permille BETWEEN 1000 AND 3000),
  -- [{ "icon": "coworking", "title": "…", "body": "…", "secret": false }], validated by the API
  perks                jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(perks) = 'array' AND jsonb_array_length(perks) <= 10),
  PRIMARY KEY (version, tier),
  -- Café is where everyone starts
  CHECK (tier <> 'cafe' OR (min_visits = 0 AND min_spend_cop = 0 AND min_stores = 0 AND multiplier_permille = 1000))
);
CREATE TRIGGER tier_config_levels_append_only BEFORE UPDATE OR DELETE ON tier_config_levels
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER tier_config_levels_no_truncate BEFORE TRUNCATE ON tier_config_levels
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

INSERT INTO tier_configs (version, window_days, grace_days, proposal, note)
VALUES (1, 90, 30, true, 'Propuesta inicial del 30-nov-2026: el dueño la revisa esta semana.');

INSERT INTO tier_config_levels (version, tier, min_visits, min_spend_cop, min_stores, multiplier_permille, perks) VALUES
  (1, 'cafe', 0, 0, 0, 1000, '[]'),
  (1, 'plata', 12, 600000, 1, 1100, '[
    {"icon": "gift", "title": "Bebida de cumpleaños", "body": "La bebida que quieras, por nuestra cuenta, la semana de tu cumpleaños.", "secret": false},
    {"icon": "coffee", "title": "Prioridad en lanzamientos", "body": "Pruebas los cafés nuevos antes que nadie.", "secret": false},
    {"icon": "coworking", "title": "Pase de coworking", "body": "2 jornadas al mes con refill de café filtrado.", "secret": false},
    {"icon": "surprise", "title": "Tu bebida de la casa, a tu nombre", "body": "Propuesta: la barra la prepara como te gusta y la llama por tu nombre.", "secret": true}
  ]'),
  (1, 'oro', 24, 1500000, 1, 1250, '[
    {"icon": "coffee", "title": "Una cortesía al mes", "body": "Un café de la carta por nuestra cuenta, cada mes.", "secret": false},
    {"icon": "event", "title": "Invitación a catas", "body": "Te reservamos un lugar en las catas de la casa.", "secret": false},
    {"icon": "coworking", "title": "Coworking en horario valle", "body": "Cuando quieras, con refill de café.", "secret": false},
    {"icon": "meeting", "title": "Sala de reuniones", "body": "2 horas al mes.", "secret": false},
    {"icon": "surprise", "title": "Una cata privada", "body": "Propuesta: una cata privada para ti y un invitado.", "secret": true}
  ]'),
  (1, 'negra', 45, 3500000, 2, 1500, '[
    {"icon": "coffee", "title": "Cortesía cada dos semanas", "body": "Un café de la carta por nuestra cuenta, cada quince días.", "secret": false},
    {"icon": "coffee", "title": "Café de lote numerado", "body": "Acceso a los lotes pequeños y numerados de la casa.", "secret": false},
    {"icon": "event", "title": "Experiencias en finca y detrás de la barra", "body": "Conoce el origen y prepara con el equipo.", "secret": false},
    {"icon": "coworking", "title": "Tu oficina en la casa", "body": "Coworking sin límite con refill de café.", "secret": false},
    {"icon": "meeting", "title": "Sala de reuniones especial", "body": "4 horas al mes, con un invitado.", "secret": false},
    {"icon": "surprise", "title": "Un día en la finca", "body": "Propuesta: un día en la finca con el equipo de origen.", "secret": true}
  ]');

-- ---------------------------------------------------------------------------
-- 2. the card each member holds
-- ---------------------------------------------------------------------------

CREATE TABLE member_tiers (
  member_id       uuid PRIMARY KEY REFERENCES members(id),
  tier            text NOT NULL DEFAULT 'cafe' CHECK (tier IN ('cafe', 'plata', 'oro', 'negra')),
  since           timestamptz NOT NULL,
  -- the last business date the card is kept while the window holds less than it asks
  grace_until     date,
  -- the business date (Bogotá) and the rules version of the last evaluation; null: never evaluated
  evaluated_on    date,
  config_version  integer REFERENCES tier_configs(version),
  evaluated_at    timestamptz,
  CHECK (tier <> 'cafe' OR grace_until IS NULL)
);
-- the daily run looks for members not evaluated today
CREATE INDEX member_tiers_due ON member_tiers (evaluated_on);
CREATE INDEX member_tiers_grace ON member_tiers (grace_until) WHERE grace_until IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. the history of cards (append-only)
-- ---------------------------------------------------------------------------

CREATE TABLE tier_history (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  member_id       uuid NOT NULL REFERENCES members(id),
  kind            text NOT NULL CHECK (kind IN ('initial', 'up', 'down', 'grace_started', 'grace_cleared')),
  from_tier       text CHECK (from_tier IN ('cafe', 'plata', 'oro', 'negra')),
  to_tier         text NOT NULL CHECK (to_tier IN ('cafe', 'plata', 'oro', 'negra')),
  grace_until     date,
  -- what evaluated it
  reason          text NOT NULL CHECK (reason IN ('signup', 'migration', 'purchase', 'reversal', 'daily')),
  purchase_id     uuid REFERENCES purchases(id),
  -- the window it was judged on
  visits          integer NOT NULL DEFAULT 0 CHECK (visits >= 0),
  spend_cop       integer NOT NULL DEFAULT 0 CHECK (spend_cop >= 0),
  stores          integer NOT NULL DEFAULT 0 CHECK (stores >= 0),
  config_version  integer REFERENCES tier_configs(version),
  at              timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'initial') = (from_tier IS NULL))
);
CREATE INDEX tier_history_member ON tier_history (member_id, id DESC);
CREATE INDEX tier_history_purchase ON tier_history (purchase_id) WHERE purchase_id IS NOT NULL;
CREATE TRIGGER tier_history_append_only BEFORE UPDATE OR DELETE ON tier_history
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER tier_history_no_truncate BEFORE TRUNCATE ON tier_history
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- a member is created at Café, whoever creates it (the sign-up, the tests' factories, a script)
CREATE FUNCTION member_tiers_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO member_tiers (member_id, tier, since) VALUES (NEW.id, 'cafe', NEW.created_at);
  INSERT INTO tier_history (member_id, kind, from_tier, to_tier, reason, at) VALUES (NEW.id, 'initial', NULL, 'cafe', 'signup', NEW.created_at);
  RETURN NULL;
END $$;
CREATE TRIGGER members_tier_start AFTER INSERT ON members FOR EACH ROW EXECUTE FUNCTION member_tiers_start();

-- ---------------------------------------------------------------------------
-- 4. the card on the purchase
-- ---------------------------------------------------------------------------

ALTER TABLE purchases
  ADD COLUMN tier text CHECK (tier IN ('cafe', 'plata', 'oro', 'negra')),
  ADD COLUMN tier_bonus integer NOT NULL DEFAULT 0 CHECK (tier_bonus >= 0);

-- the window of the cards reads posted purchases by member and business date
CREATE INDEX purchases_member_posted_day ON purchases (member_id, business_date) WHERE status = 'posted';

-- ---------------------------------------------------------------------------
-- 5. the ledger's new kind
-- ---------------------------------------------------------------------------

ALTER TABLE cereza_ledger DROP CONSTRAINT cereza_ledger_kind_check;
ALTER TABLE cereza_ledger ADD CONSTRAINT cereza_ledger_kind_check CHECK (kind IN (
  'welcome','purchase','grain_bonus','prepaid_bonus','stamp_bonus',
  'redemption','redemption_release','invitation','migration',
  'adjustment','reversal','expiry','debt_repayment','tier_bonus'));

-- ---------------------------------------------------------------------------
-- 6. every existing member starts at Café (evaluated by the API at boot)
-- ---------------------------------------------------------------------------

INSERT INTO member_tiers (member_id, tier, since)
SELECT id, 'cafe', now() FROM members;
INSERT INTO tier_history (member_id, kind, from_tier, to_tier, reason)
SELECT id, 'initial', NULL, 'cafe', 'migration' FROM members;

-- ---------------------------------------------------------------------------
-- 7. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT ON tier_configs, tier_config_levels, tier_history TO loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON tier_configs, tier_config_levels, tier_history FROM loyalty_service;
GRANT SELECT, INSERT, UPDATE ON member_tiers TO loyalty_service;
REVOKE DELETE, TRUNCATE ON member_tiers FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;
