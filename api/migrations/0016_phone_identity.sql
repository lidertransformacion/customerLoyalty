-- Brújula, migration 0016: an account with a phone, no cedula and no password (21-Dec, Felipe).
-- Forward only. Additive for a build written against 0015: every old row keeps its cedula and password.
--
-- The door of a new account is the member's mobile: first name, surname and phone, nothing else.
-- The cedula comes later, for the higher levels, and a password is not asked at all: on another
-- phone the member signs in with a code sent to their number (`POST /auth/code`,
-- `POST /auth/code/login`; src/login-codes). The old door (cedula + password) stays for the
-- accounts that have it.
--
--   1. members: cedula_hmac and password_hash become nullable. A password without a cedula is
--      useless (the sign-in by password is by cedula), so the check forbids it.
--   2. member_contacts: one live account per phone. Earlier duplicates (two members who typed
--      the same number) keep the newest row live; the older ones are closed with removed_at, as
--      a replaced contact is, never deleted.
--   3. login_codes: the codes sent, hashed (keyed, like the reset codes), with their tries. One
--      open code per member; a new one cancels the previous one. Not a book: the row is updated
--      in place (attempts, used_at, cancelled_at).
--   4. grants for loyalty_service (0003): SELECT, INSERT, UPDATE; never DELETE nor TRUNCATE.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. members without a cedula or a password
-- ---------------------------------------------------------------------------

ALTER TABLE members ALTER COLUMN cedula_hmac DROP NOT NULL;
ALTER TABLE members ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE members ADD CONSTRAINT members_password_needs_cedula CHECK (password_hash IS NULL OR cedula_hmac IS NOT NULL);

-- ---------------------------------------------------------------------------
-- 2. one live account per phone
-- ---------------------------------------------------------------------------

UPDATE member_contacts AS older
SET removed_at = now()
FROM member_contacts AS newer
WHERE older.kind = 'phone' AND newer.kind = 'phone'
  AND older.removed_at IS NULL AND newer.removed_at IS NULL
  AND older.value = newer.value
  AND older.member_id <> newer.member_id
  AND (older.created_at, older.id) < (newer.created_at, newer.id);

CREATE UNIQUE INDEX member_contacts_phone_identity ON member_contacts (value) WHERE kind = 'phone' AND removed_at IS NULL;

-- ---------------------------------------------------------------------------
-- 3. the sign-in codes
-- ---------------------------------------------------------------------------

CREATE TABLE login_codes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id     uuid NOT NULL REFERENCES members(id),
  contact_id    uuid NOT NULL REFERENCES member_contacts(id),
  -- HMAC-SHA256 under the password pepper, like password_resets.code_hash; the code itself is never stored
  code_hash     bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  channel       text NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'log')),
  attempts      smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  cancelled_at  timestamptz,
  -- /24 or /64 of the phone that asked, never the full address
  ip_prefix     text,
  CHECK (used_at IS NULL OR cancelled_at IS NULL)
);
CREATE UNIQUE INDEX login_codes_one_open ON login_codes (member_id) WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX login_codes_member_created ON login_codes (member_id, created_at);

-- ---------------------------------------------------------------------------
-- 4. grants
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON login_codes TO loyalty_service;
REVOKE DELETE, TRUNCATE ON login_codes FROM loyalty_service;
