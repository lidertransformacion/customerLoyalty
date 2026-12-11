-- Brújula, migration 0015: push notifications to the native app.
-- Forward only. Additive for a build written against 0014.
--
-- The Expo app wraps the web app. Its native shell gets an Expo push token and the page registers
-- it with the member's session (`PUT /me/push-devices`). The API sends a push AFTER the commit of
-- what it announces (an order handed over at the bar, cerezas credited at the counter), never
-- inside the transaction (src/push).
--
--   1. the `push_notifications` flag, on.
--   2. push_devices: one row per token (the token is UNIQUE). Registering a token that another
--      member held moves the row to the caller (a phone signed in with another account); a row
--      is never deleted: sign-out, unregistering, a provider's «DeviceNotRegistered», or closing
--      all of a member's sessions revoke it (revoked_at, revoked_reason). Registering it again
--      brings it back. Not a book: the row is updated in place.
--   3. grants for loyalty_service (0003): SELECT, INSERT, UPDATE; never DELETE nor TRUNCATE.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the flag
-- ---------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled) VALUES ('push_notifications', true) ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. the devices
-- ---------------------------------------------------------------------------

CREATE TABLE push_devices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id       uuid NOT NULL REFERENCES members(id),
  -- the member session that registered it (or last moved it); its end revokes the device
  session_id      uuid REFERENCES sessions(id),
  -- `ExponentPushToken[…]` or `ExpoPushToken[…]`; bounded, never logged
  token           text NOT NULL UNIQUE
                    CHECK (char_length(token) BETWEEN 20 AND 200 AND token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$'),
  platform        text NOT NULL CHECK (platform IN ('ios', 'android')),
  app_version     text CHECK (app_version IS NULL OR (char_length(app_version) BETWEEN 1 AND 40 AND app_version ~ '^[A-Za-z0-9._+-]+$')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  revoked_reason  text CHECK (revoked_reason IS NULL OR (char_length(revoked_reason) BETWEEN 1 AND 64 AND revoked_reason ~ '^[a-z_]+$')),
  CONSTRAINT push_devices_revoked_reason CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX push_devices_member_live ON push_devices (member_id) WHERE revoked_at IS NULL;
CREATE INDEX push_devices_session_live ON push_devices (session_id) WHERE revoked_at IS NULL AND session_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON push_devices TO loyalty_service;
REVOKE DELETE, TRUNCATE ON push_devices FROM loyalty_service;
