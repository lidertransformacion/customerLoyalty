-- Brújula, migration 0011: identity verification, verification level 2.
-- Forward only. Additive for a build written against 0010.
--
-- Level 2 has two paths (src/contract/api.ts, VERIFICATION_LEVELS):
--   * a provider (document + liveness on the provider's own page), optional, after a separate
--     consent for biometric data (Ley 1581 de 2012, datos sensibles);
--   * in person at a store: a lead or an admin holds the physical cédula (Decreto 1377 de 2013,
--     art. 6: nothing is conditioned on giving sensitive data).
--
--   1. consents: the purpose `biometrics`, and `text_version` (the version of that consent's own
--      text, IDENTITY_CONSENT_VERSION of src/data/rules.ts). The book stays append-only.
--   2. members: when level 2 was reached and how (`provider` | `in_person`).
--   3. identity_sessions: one attempt at the provider. Never an image, a name from the document nor
--      the document's number: the decision, a reason code, the document type, its last four, and
--      whether its number matched the account's cédula (compared as the keyed hash).
--   4. identity_events: what the provider said and when, append-only, payload built by the API from
--      normalised fields (no personal data).
--   5. grants for loyalty_service (0003).
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. consents: the biometric purpose and the version of its text
-- ---------------------------------------------------------------------------

ALTER TABLE consents DROP CONSTRAINT consents_purpose_check;
ALTER TABLE consents ADD CONSTRAINT consents_purpose_check CHECK (purpose IN (
  'adult','data_treatment','terms',
  'personalisation','marketing_whatsapp','marketing_email','marketing_sms',
  'demographics',
  'biometrics'));

-- No default: existing rows are not rewritten (the append-only triggers are row triggers; DDL
-- does not fire them), they simply read null.
ALTER TABLE consents
  ADD COLUMN text_version text
    CONSTRAINT consents_text_version_shape CHECK (text_version IS NULL OR text_version ~ '^[A-Za-z0-9._-]{1,40}$');
-- a biometric consent names the text it answers, granted or withdrawn
ALTER TABLE consents
  ADD CONSTRAINT consents_biometrics_text CHECK (purpose <> 'biometrics' OR text_version IS NOT NULL);

-- ---------------------------------------------------------------------------
-- 2. members: level 2, when and how
-- ---------------------------------------------------------------------------

ALTER TABLE members
  ADD COLUMN identity_verified_at timestamptz,
  ADD COLUMN identity_verified_via text
    CONSTRAINT members_identity_verified_via_check CHECK (identity_verified_via IS NULL OR identity_verified_via IN ('provider', 'in_person')),
  ADD CONSTRAINT members_identity_verified_pair CHECK ((identity_verified_at IS NULL) = (identity_verified_via IS NULL)),
  ADD CONSTRAINT members_identity_verified_level CHECK (identity_verified_at IS NULL OR verification_level = 2);

-- ---------------------------------------------------------------------------
-- 3. identity_sessions
-- ---------------------------------------------------------------------------

CREATE TABLE identity_sessions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id            uuid NOT NULL REFERENCES members(id),
  -- the provider that holds it (`sandbox` in development)
  provider             text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  -- the provider's own id of the session, once it has one
  provider_session_id  text CHECK (provider_session_id IS NULL OR char_length(provider_session_id) BETWEEN 1 AND 128),
  -- created: saved, the provider not called yet (the app sees it as pending)
  status               text NOT NULL DEFAULT 'created'
                         CHECK (status IN ('created', 'pending', 'approved', 'declined', 'resubmission', 'expired', 'error')),
  -- IDENTITY_REASONS of the contract
  reason               text CHECK (reason IS NULL OR reason IN (
                         'document_unreadable', 'document_not_accepted', 'liveness_failed', 'face_mismatch',
                         'cedula_mismatch', 'registry_invalid', 'provider_error')),
  -- the provider's page the member was sent to (kept so a retried request gets the same answer)
  redirect_url         text CHECK (redirect_url IS NULL OR char_length(redirect_url) BETWEEN 1 AND 2048),
  -- what the provider read, reduced: the type, the last four. Never the number, a name or an image.
  document_type        text CHECK (document_type IS NULL OR document_type IN ('CC', 'CE', 'PP', 'other')),
  document_last4       text CHECK (document_last4 IS NULL OR document_last4 ~ '^[0-9A-Z]{1,4}$'),
  -- did the document's number, hashed with the cédula key, equal the account's cedula_hmac
  cedula_match         boolean,
  -- the Registraduría (database validation) as the provider reported it; null when not performed
  registry_match       text CHECK (registry_match IS NULL OR registry_match IN ('full_match', 'partial_match', 'no_match', 'inconclusive')),
  -- the version of the biometric consent text accepted to start it, and that consent's row (no
  -- foreign key: nothing references the consents book, whose own trigger refuses a TRUNCATE)
  consent_version      text NOT NULL CHECK (consent_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  consent_id           bigint,
  idempotency_key      uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  -- the last time the API asked the provider (polls are spaced a few seconds apart)
  last_checked_at      timestamptz,
  -- when it became approved, declined, expired or error
  decided_at           timestamptz,
  -- the server's own limit (IDENTITY_SESSION_EXPIRY_MINUTES); a later decision still settles it
  expires_at           timestamptz NOT NULL,
  UNIQUE (member_id, idempotency_key),
  CONSTRAINT identity_sessions_decided_when_final CHECK ((status IN ('approved', 'declined', 'expired', 'error')) = (decided_at IS NOT NULL)),
  CONSTRAINT identity_sessions_match_when_decided CHECK (cedula_match IS NULL OR status IN ('approved', 'declined')),
  CONSTRAINT identity_sessions_approved_matches CHECK (status <> 'approved' OR cedula_match IS TRUE),
  CONSTRAINT identity_sessions_expiry_after_start CHECK (expires_at > created_at)
);
CREATE INDEX identity_sessions_member ON identity_sessions (member_id, created_at DESC);
-- a provider's id names one session
CREATE UNIQUE INDEX identity_sessions_provider_session ON identity_sessions (provider, provider_session_id) WHERE provider_session_id IS NOT NULL;
-- one open session per member
CREATE UNIQUE INDEX identity_sessions_one_open ON identity_sessions (member_id) WHERE status IN ('created', 'pending', 'resubmission');

-- What a session is never changes, and its status only moves forward:
--   created      -> pending | approved | declined | resubmission | expired | error
--   pending      -> approved | declined | resubmission | expired | error
--   resubmission -> pending | approved | declined | expired | error   (the member redoes a step)
--   expired      -> approved | declined   (the expiry is the server's guess; the provider's later
--                                          decision wins)
CREATE FUNCTION identity_sessions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.provider <> OLD.provider OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.created_at <> OLD.created_at OR NEW.consent_version <> OLD.consent_version
     OR NEW.consent_id IS DISTINCT FROM OLD.consent_id OR NEW.expires_at <> OLD.expires_at THEN
    RAISE EXCEPTION 'an identity session keeps its member, provider, key, consent and dates'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.provider_session_id IS NOT NULL AND NEW.provider_session_id IS DISTINCT FROM OLD.provider_session_id THEN
    RAISE EXCEPTION 'an identity session keeps the provider id it was given' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'created' AND NEW.status IN ('pending', 'approved', 'declined', 'resubmission', 'expired', 'error'))
    OR (OLD.status = 'pending' AND NEW.status IN ('approved', 'declined', 'resubmission', 'expired', 'error'))
    OR (OLD.status = 'resubmission' AND NEW.status IN ('pending', 'approved', 'declined', 'expired', 'error'))
    OR (OLD.status = 'expired' AND NEW.status IN ('approved', 'declined'))
  ) THEN
    RAISE EXCEPTION 'an identity session cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER identity_sessions_guard BEFORE UPDATE ON identity_sessions FOR EACH ROW EXECUTE FUNCTION identity_sessions_guard();
CREATE TRIGGER identity_sessions_touch BEFORE UPDATE ON identity_sessions FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- 4. identity_events (append-only): what each provider said, and when
-- ---------------------------------------------------------------------------

CREATE TABLE identity_events (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- null when the notice names no session we know (logged anyway)
  session_id           uuid REFERENCES identity_sessions(id),
  provider             text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  provider_session_id  text CHECK (provider_session_id IS NULL OR char_length(provider_session_id) BETWEEN 1 AND 128),
  -- create: the answer to starting it · poll: asked by the API · webhook: the provider's notice ·
  -- sandbox: the member's decision in development · expiry: the server gave up waiting
  source               text NOT NULL CHECK (source IN ('create', 'poll', 'webhook', 'sandbox', 'expiry')),
  -- the provider's status, normalised; null when it said nothing readable
  status               text CHECK (status IS NULL OR status IN ('pending', 'approved', 'declined', 'resubmission', 'expired', 'error')),
  -- webhooks only: did the signature check
  signature_ok         boolean,
  -- normalised facts only (status, reason, document type, registry result, match): built by the API
  payload              jsonb NOT NULL DEFAULT '{}',
  received_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (source = 'webhook' OR signature_ok IS NULL)
);
CREATE INDEX identity_events_session ON identity_events (session_id, id DESC) WHERE session_id IS NOT NULL;
CREATE INDEX identity_events_received ON identity_events (received_at);
CREATE TRIGGER identity_events_append_only BEFORE UPDATE OR DELETE ON identity_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER identity_events_no_truncate BEFORE TRUNCATE ON identity_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 5. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT ON identity_events TO loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON identity_events FROM loyalty_service;
GRANT SELECT, INSERT, UPDATE ON identity_sessions TO loyalty_service;
REVOKE DELETE, TRUNCATE ON identity_sessions FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;
