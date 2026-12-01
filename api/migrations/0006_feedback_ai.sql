-- Brújula, migration 0006: «¿Cómo estuvo?» and the AI layer (Claude, server side).
-- Forward only. Additive for a build written against 0005.
--
--   1. feedback: a rating (1–5) and an optional comment after a delivered order or a registered
--      purchase, or a skip («Ahora no», rating null). Append-only, once per order or purchase.
--   2. feedback_analyses: what the model (or the rule) said about a comment. Append-only: a retry
--      after a failure is a new row; the newest row of a comment is its analysis.
--   3. feedback_alerts: a 1–2 star rating, or a negative / repair analysis, for the store's leads
--      and the admin. One per feedback; only «Marcar atendido» changes it, once.
--   4. member_ai_profiles: the member's AI picks, taste summary and segments, one row per member,
--      replaced on each refresh and erased with `personalisation` (withdrawal or deletion).
--   5. ai_usage: every model call, with its tokens and estimated cost (never its content).
--      Append-only; the monthly budget is counted from it.
--   6. ai_batches: the nightly profile refresh through the Message Batches API.
--   7. the two flags, off.
--   8. grants for loyalty_service (0003).
--
-- Nothing here holds a cedula or a contact. The comment is kept as the member wrote it (the team
-- reads it); what goes to the model is scrubbed first, in the API, and never stored.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. feedback
-- ---------------------------------------------------------------------------

CREATE TABLE feedback (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id    uuid NOT NULL REFERENCES members(id),
  subject      text NOT NULL CHECK (subject IN ('order', 'purchase')),
  order_id     uuid REFERENCES orders(id),
  purchase_id  uuid REFERENCES purchases(id),
  store_id     text NOT NULL REFERENCES stores(id),
  -- null: «Ahora no», the visit is not asked about again
  rating       smallint CHECK (rating BETWEEN 1 AND 5),
  comment      text CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 280),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((subject = 'order') = (order_id IS NOT NULL)),
  CHECK ((subject = 'purchase') = (purchase_id IS NOT NULL)),
  CHECK (rating IS NOT NULL OR comment IS NULL)
);
CREATE UNIQUE INDEX feedback_once_per_order ON feedback (member_id, order_id) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX feedback_once_per_purchase ON feedback (member_id, purchase_id) WHERE purchase_id IS NOT NULL;
CREATE INDEX feedback_member_recent ON feedback (member_id, created_at DESC);
CREATE INDEX feedback_store_recent ON feedback (store_id, created_at DESC);
CREATE TRIGGER feedback_append_only BEFORE UPDATE OR DELETE ON feedback
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER feedback_no_truncate BEFORE TRUNCATE ON feedback
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 2. feedback_analyses
-- ---------------------------------------------------------------------------

CREATE TABLE feedback_analyses (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feedback_id    uuid NOT NULL REFERENCES feedback(id),
  -- done: an analysis; failed: try again later; refused / invalid: the model declined or answered
  -- out of shape (not tried again); skipped: nothing to send (flag off, budget spent, no key)
  status         text NOT NULL CHECK (status IN ('done', 'failed', 'refused', 'invalid', 'skipped')),
  sentiment      text CHECK (sentiment IN ('positive', 'neutral', 'negative')),
  score          real CHECK (score BETWEEN -1 AND 1),
  topics         text[] NOT NULL DEFAULT '{}',
  urgency        text CHECK (urgency IN ('none', 'follow_up', 'repair')),
  summary        text CHECK (summary IS NULL OR char_length(summary) BETWEEN 1 AND 120),
  -- a reason code (`flag_off`, `budget_spent`, `rate_limited`…), never text from the model
  note           text CHECK (note IS NULL OR note ~ '^[a-z_]{1,40}$'),
  model          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'done' OR (sentiment IS NOT NULL AND score IS NOT NULL AND urgency IS NOT NULL AND summary IS NOT NULL)),
  CHECK (topics <@ ARRAY['servicio', 'tiempo_de_espera', 'temperatura', 'sabor', 'preparacion', 'precio', 'limpieza', 'ambiente', 'app', 'otro']::text[])
);
CREATE INDEX feedback_analyses_feedback ON feedback_analyses (feedback_id, id DESC);
CREATE TRIGGER feedback_analyses_append_only BEFORE UPDATE OR DELETE ON feedback_analyses
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER feedback_analyses_no_truncate BEFORE TRUNCATE ON feedback_analyses
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 3. feedback_alerts
-- ---------------------------------------------------------------------------

CREATE TABLE feedback_alerts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id   uuid NOT NULL UNIQUE REFERENCES feedback(id),
  member_id     uuid NOT NULL REFERENCES members(id),
  store_id      text NOT NULL REFERENCES stores(id),
  reason        text NOT NULL CHECK (reason IN ('low_rating', 'negative', 'repair')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  attended_at   timestamptz,
  attended_by   uuid REFERENCES staff_users(id),
  CHECK ((attended_at IS NULL) = (attended_by IS NULL))
);
CREATE INDEX feedback_alerts_open ON feedback_alerts (store_id, created_at DESC) WHERE attended_at IS NULL;
CREATE INDEX feedback_alerts_recent ON feedback_alerts (created_at DESC);
CREATE TRIGGER feedback_alerts_no_delete BEFORE DELETE ON feedback_alerts FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER feedback_alerts_no_truncate BEFORE TRUNCATE ON feedback_alerts FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
-- an alert is attended once; what it is about never changes (its reason may: a rule's `low_rating` can become the analysis' `repair`)
CREATE FUNCTION feedback_alerts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.feedback_id <> OLD.feedback_id OR NEW.member_id <> OLD.member_id OR NEW.store_id <> OLD.store_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an alert keeps what it is about' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.attended_at IS NOT NULL AND (NEW.attended_at IS DISTINCT FROM OLD.attended_at OR NEW.attended_by IS DISTINCT FROM OLD.attended_by) THEN
    RAISE EXCEPTION 'an attended alert stays attended' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER feedback_alerts_guard BEFORE UPDATE ON feedback_alerts FOR EACH ROW EXECUTE FUNCTION feedback_alerts_guard();

-- ---------------------------------------------------------------------------
-- 4. member_ai_profiles
-- ---------------------------------------------------------------------------

CREATE TABLE member_ai_profiles (
  member_id         uuid PRIMARY KEY REFERENCES members(id),
  -- [{ "itemId": "co-latte", "note": "…" }], validated by the API against the catalogue
  picks             jsonb NOT NULL CHECK (jsonb_typeof(picks) = 'array' AND jsonb_array_length(picks) BETWEEN 1 AND 8),
  summary           text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 140),
  segments          text[] NOT NULL DEFAULT '{}',
  -- SHA-256 of the signal summary the picks were made from: nothing new, no new call
  signals_hash      text NOT NULL CHECK (signals_hash ~ '^[0-9a-f]{64}$'),
  model             text NOT NULL,
  via               text NOT NULL CHECK (via IN ('direct', 'batch')),
  input_tokens      integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens     integer NOT NULL CHECK (output_tokens >= 0),
  cost_usd          numeric(12, 6) NOT NULL CHECK (cost_usd >= 0),
  generated_at      timestamptz NOT NULL,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER member_ai_profiles_touch BEFORE UPDATE ON member_ai_profiles FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- 5. ai_usage
-- ---------------------------------------------------------------------------

CREATE TABLE ai_usage (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at                     timestamptz NOT NULL DEFAULT now(),
  purpose                text NOT NULL CHECK (purpose IN ('sentiment', 'profile', 'profile_batch')),
  model                  text NOT NULL,
  outcome                text NOT NULL CHECK (outcome IN ('ok', 'refused', 'max_tokens', 'invalid', 'error')),
  input_tokens           integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens          integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_write_tokens     integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cache_read_tokens      integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cost_usd               numeric(12, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  -- an Anthropic request or batch id, for support; never content
  request_ref            text CHECK (request_ref IS NULL OR char_length(request_ref) <= 120)
);
CREATE INDEX ai_usage_at ON ai_usage (at);
CREATE TRIGGER ai_usage_append_only BEFORE UPDATE OR DELETE ON ai_usage
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ai_usage_no_truncate BEFORE TRUNCATE ON ai_usage
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 6. ai_batches
-- ---------------------------------------------------------------------------

CREATE TABLE ai_batches (
  id              text PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 120),
  -- `nightly`: the scheduled refresh (one per business date); `manual`: `npm run ai:refresh -- --batch`
  kind            text NOT NULL CHECK (kind IN ('nightly', 'manual')),
  business_date   date NOT NULL,
  status          text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'collected', 'failed')),
  members         uuid[] NOT NULL,
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  collected_at    timestamptz,
  succeeded       integer,
  errored         integer
);
CREATE UNIQUE INDEX ai_batches_one_nightly ON ai_batches (business_date) WHERE kind = 'nightly';
CREATE INDEX ai_batches_pending ON ai_batches (submitted_at) WHERE status = 'submitted';

-- ---------------------------------------------------------------------------
-- 7. the flags, off (the owner switches them on from the panel)
-- ---------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled) VALUES ('ai_recommendations', false), ('ai_sentiment', false) ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 8. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT ON feedback, feedback_analyses, ai_usage TO loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON feedback, feedback_analyses, ai_usage FROM loyalty_service;
GRANT SELECT, INSERT, UPDATE ON feedback_alerts, ai_batches TO loyalty_service;
REVOKE DELETE, TRUNCATE ON feedback_alerts, ai_batches FROM loyalty_service;
-- derived from personal activity: replaced on refresh, erased with `personalisation`
GRANT SELECT, INSERT, UPDATE, DELETE ON member_ai_profiles TO loyalty_service;
REVOKE TRUNCATE ON member_ai_profiles FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;
