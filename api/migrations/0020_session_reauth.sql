-- Brújula, migration 0020: re-confirming a session with a code to the mobile on file (29-Dec).
-- Forward only. Additive: a build written against 0019 keeps working.
--
-- The mobile is the door, so changing the mobile is changing the door. A member session is
-- "fresh" for a few minutes after it was opened (the code was just typed) or after a code sent
-- to the number ON FILE re-confirmed it (`POST /me/reauth/code`, `POST /me/reauth`); only a
-- fresh session may ask for a code to a new number or store it. A session left open on a lost
-- phone, or copied from it, is not enough to take the account along.
--
--   1. sessions.reauthenticated_at: when the last such code was typed on this session.
--   2. otp_requests.purpose gains `reauth`: a code to the number on file, counted like the others.
-- No password route for members is left (`POST /me/password` and `POST /counter/password-resets`
-- are gone; `password_resets` stays as history and receives no new row).
-- The runner wraps this file in one transaction.

ALTER TABLE sessions ADD COLUMN reauthenticated_at timestamptz;

ALTER TABLE otp_requests DROP CONSTRAINT otp_requests_purpose_check;
ALTER TABLE otp_requests ADD CONSTRAINT otp_requests_purpose_check CHECK (purpose IN ('login', 'contact', 'reauth'));
