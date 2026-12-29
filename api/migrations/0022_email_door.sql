-- Brújula, migration 0022: the email as a second door (29-Dec, Santiago).
-- Forward only. Additive for a build written against 0021, except for the two renamed columns of 1.
--
-- A member still creates the account with the mobile, but may also sign in with a code sent to an
-- email they verified: an email joins an account only with the code Twilio Verify sent to it
-- (channel `email`), and only a verified email opens the door.
--
--   1. otp_requests counts codes to emails too: `phone_hmac` becomes `contact_hmac` (the keyed hash
--      of the mobile in E.164 or of the email in lower case), `phone_last4` becomes `contact_last4`
--      (null for an email), `country` is null for an email, `kind` says which, and `channel` admits
--      `email`.
--   2. One live VERIFIED email per account across the house (`member_contacts_email_identity`): the
--      door by email must open exactly one account. Unverified emails are not counted: they never
--      open anything.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. requests for a code, to a mobile or to an email
-- ---------------------------------------------------------------------------

ALTER TABLE otp_requests RENAME COLUMN phone_hmac TO contact_hmac;
ALTER TABLE otp_requests RENAME COLUMN phone_last4 TO contact_last4;
ALTER TABLE otp_requests ADD COLUMN kind text NOT NULL DEFAULT 'phone' CHECK (kind IN ('phone', 'email'));
ALTER TABLE otp_requests ALTER COLUMN contact_last4 DROP NOT NULL;
ALTER TABLE otp_requests ALTER COLUMN country DROP NOT NULL;
-- a mobile carries its country and its last four digits; an email carries neither
ALTER TABLE otp_requests ADD CONSTRAINT otp_requests_kind_shape CHECK ((kind = 'phone') = (country IS NOT NULL AND contact_last4 IS NOT NULL));
ALTER TABLE otp_requests DROP CONSTRAINT otp_requests_channel_check;
ALTER TABLE otp_requests ADD CONSTRAINT otp_requests_channel_check CHECK (channel IN ('sms', 'whatsapp', 'email', 'log'));
-- a code to an email travels by email (or to the development log); a code to a mobile never does
ALTER TABLE otp_requests ADD CONSTRAINT otp_requests_channel_kind CHECK (
  (kind = 'email' AND channel IN ('email', 'log')) OR (kind = 'phone' AND channel IN ('sms', 'whatsapp', 'log'))
);

-- ---------------------------------------------------------------------------
-- 2. a verified email opens one account
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX member_contacts_email_identity ON member_contacts (value) WHERE kind = 'email' AND removed_at IS NULL AND verified_at IS NOT NULL;
