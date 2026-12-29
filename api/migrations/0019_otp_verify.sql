-- Brújula, migration 0019: the code sent to the mobile is the only door (29-Dec, Twilio Verify).
-- Forward only. Additive for a build written against 0018, except for 3: every member session is closed.
--
-- Since 21-Dec an account's door is its phone. From now on the code is the ONLY way a member
-- signs in or signs up: no password, no counter reset code opens a member session any more
-- (`POST /auth/login` and `POST /auth/password-reset/consume` are gone; staff keep theirs). The
-- code itself is sent and checked by Twilio Verify, so the server stores no code hash any more
-- (`login_codes`, 0016, stays as history and receives no new row).
--
--   1. otp_requests: every request for a code, so the server can count them per number, per
--      network and for the whole house (each costs money). The number is kept as a keyed hash and
--      its last four digits; the client address as its /24 or /64. Rows are added, and updated
--      once with what the sender answered; never deleted.
--   2. phone_proofs: the proof that a number just received a code and has no account yet: the
--      sign-up carries it. A random token, stored hashed under the password pepper; ten minutes,
--      one use, bound to the number. Updated once (used_at); never deleted.
--   3. Every member session open before this change is closed, and the phones registered for
--      push under them: everybody comes back through the code. Staff sessions are untouched.
--   4. grants for loyalty_service (0003): SELECT, INSERT, UPDATE; never DELETE nor TRUNCATE.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the requests for a code
-- ---------------------------------------------------------------------------

CREATE TABLE otp_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- HMAC-SHA256 of the E.164 number under the cedula key (purpose "phone"); the number itself is not here
  phone_hmac         bytea NOT NULL CHECK (octet_length(phone_hmac) = 32),
  phone_last4        text NOT NULL CHECK (phone_last4 ~ '^[0-9]{4}$'),
  -- ISO 3166-1 alpha-2 of the number
  country            text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  -- why: a sign-in or sign-up (`login`), or a signed-in member adding a new number (`contact`)
  purpose            text NOT NULL CHECK (purpose IN ('login', 'contact')),
  channel            text NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'log')),
  -- the signed-in member who asked, for `contact`; null at the door
  member_id          uuid REFERENCES members(id),
  -- /24 or /64 of the phone that asked, never the full address
  ip_prefix          text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  -- what the sender answered: `sent`, or `failed` with its numeric code; `pending` until it answers
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  verification_sid   text CHECK (verification_sid IS NULL OR verification_sid ~ '^VE[0-9a-f]{32}$'),
  sender_error_code  integer
);
CREATE INDEX otp_requests_phone_created ON otp_requests (phone_hmac, created_at);
CREATE INDEX otp_requests_ip_created ON otp_requests (ip_prefix, created_at);
CREATE INDEX otp_requests_created ON otp_requests (created_at);

-- ---------------------------------------------------------------------------
-- 2. the proof a sign-up carries
-- ---------------------------------------------------------------------------

CREATE TABLE phone_proofs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hmac    bytea NOT NULL CHECK (octet_length(phone_hmac) = 32),
  -- HMAC-SHA256 of the token under the password pepper (purpose "phone_proof"); the token travels to the phone and nowhere else
  token_hash    bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  -- the member the proof created, once used
  member_id     uuid REFERENCES members(id),
  ip_prefix     text,
  CHECK (member_id IS NULL OR used_at IS NOT NULL)
);
CREATE INDEX phone_proofs_phone_created ON phone_proofs (phone_hmac, created_at);

-- ---------------------------------------------------------------------------
-- 3. everybody comes back through the code
-- ---------------------------------------------------------------------------

UPDATE sessions SET revoked_at = now(), revoked_reason = 'otp_rollout'
WHERE subject_type = 'member' AND revoked_at IS NULL;

UPDATE push_devices SET revoked_at = now(), revoked_reason = 'otp_rollout'
WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- 4. grants
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON otp_requests TO loyalty_service;
REVOKE DELETE, TRUNCATE ON otp_requests FROM loyalty_service;
GRANT SELECT, INSERT, UPDATE ON phone_proofs TO loyalty_service;
REVOKE DELETE, TRUNCATE ON phone_proofs FROM loyalty_service;
