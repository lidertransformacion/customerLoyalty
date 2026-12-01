-- Brújula, migration 0010: the member's card in Apple Wallet and Google Wallet.
-- Forward only. Additive for a build written against 0009.
--
--   1. the `wallet_passes` flag, off.
--   2. wallet_passes: one card per member, made the first time the member asks for a pass. Its
--      serial is random (no cédula, no member id) and is the card code's id, the Apple serial
--      number and the Google object id. code_version only goes up: bumping it revokes the card
--      code a pass carries (the counter refuses the old one) and the pass is updated by push.
--   3. apple_pass_devices / apple_pass_registrations: which iPhones hold which pass, for the
--      update pushes (Apple's pass web service). Not a book: a device that removes the pass is
--      deleted, as Apple asks.
--   4. the update queue: change_seq goes up, inside the same transaction, whenever what a pass
--      shows changes (cerezas, stamps, card, name, status); the API's worker sends the Apple push
--      and the Google update after commit and moves synced_seq. A pass with nothing to send costs
--      one UPDATE of zero rows, and the money's transaction never waits on a network.
--   5. grants for loyalty_service (0003).
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the flag
-- ---------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled) VALUES ('wallet_passes', false) ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. the card
-- ---------------------------------------------------------------------------

CREATE TABLE wallet_passes (
  member_id         uuid PRIMARY KEY REFERENCES members(id),
  -- 16 characters of upper-case base32 (80 random bits): QR alphanumeric mode
  serial            text NOT NULL UNIQUE CHECK (serial ~ '^[A-Z2-7]{16}$'),
  code_version      integer NOT NULL DEFAULT 1 CHECK (code_version BETWEEN 1 AND 1000000),
  -- when the member first downloaded the Apple pass / opened the Google save link
  apple_issued_at   timestamptz,
  google_issued_at  timestamptz,
  -- the update queue: what changed (change_seq) and what was sent (synced_seq)
  change_seq        bigint NOT NULL DEFAULT 0,
  synced_seq        bigint NOT NULL DEFAULT 0,
  sync_attempts     integer NOT NULL DEFAULT 0 CHECK (sync_attempts >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  -- when the content was last marked as changed for Apple Wallet (`passesUpdatedSince`, Last-Modified)
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wallet_passes_synced_behind CHECK (synced_seq BETWEEN 0 AND change_seq)
);
CREATE INDEX wallet_passes_pending ON wallet_passes (updated_at) WHERE change_seq > synced_seq;

-- A card keeps its member and its serial, and its code version never goes back (an old code
-- must never come back to life).
CREATE FUNCTION wallet_passes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.serial <> OLD.serial OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a wallet card keeps its member, serial and creation time'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.code_version < OLD.code_version THEN
    RAISE EXCEPTION 'a card code version only goes up' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.change_seq < OLD.change_seq OR NEW.synced_seq < OLD.synced_seq THEN
    RAISE EXCEPTION 'the update queue only moves forward' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_passes_guard BEFORE UPDATE ON wallet_passes
  FOR EACH ROW EXECUTE FUNCTION wallet_passes_guard();

-- ---------------------------------------------------------------------------
-- 3. Apple Wallet devices
-- ---------------------------------------------------------------------------

CREATE TABLE apple_pass_devices (
  -- Apple's device library identifier
  device_id   text PRIMARY KEY CHECK (device_id ~ '^[A-Za-z0-9._-]{1,128}$'),
  -- (PostgreSQL caps a regex repetition at 255: the length is its own check)
  push_token  text NOT NULL CHECK (char_length(push_token) BETWEEN 1 AND 256 AND push_token ~ '^[A-Za-z0-9]+$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER apple_pass_devices_touch BEFORE UPDATE ON apple_pass_devices
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE apple_pass_registrations (
  device_id   text NOT NULL REFERENCES apple_pass_devices(device_id) ON DELETE CASCADE,
  serial      text NOT NULL REFERENCES wallet_passes(serial),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, serial)
);
CREATE INDEX apple_pass_registrations_serial ON apple_pass_registrations (serial);

-- ---------------------------------------------------------------------------
-- 4. the update queue: what a pass shows changed
-- ---------------------------------------------------------------------------

-- One UPDATE, of zero rows for a member without a card. Runs as the caller (the service role
-- holds UPDATE on wallet_passes), in the caller's transaction: rolled back with it.
CREATE FUNCTION wallet_pass_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'members' THEN
    UPDATE wallet_passes SET change_seq = change_seq + 1 WHERE member_id = NEW.id;
  ELSE
    UPDATE wallet_passes SET change_seq = change_seq + 1 WHERE member_id = NEW.member_id;
  END IF;
  RETURN NULL;
END $$;

-- cerezas (and debt): every row of the book
CREATE TRIGGER cereza_ledger_wallet_pass AFTER INSERT ON cereza_ledger
  FOR EACH ROW EXECUTE FUNCTION wallet_pass_touch();
-- stamps: a new one, or one revoked by a reversal
CREATE TRIGGER stamps_wallet_pass AFTER INSERT OR UPDATE OF revoked_at ON stamps
  FOR EACH ROW EXECUTE FUNCTION wallet_pass_touch();
-- the card (Café, Plata, Oro, Negra)
CREATE TRIGGER member_tiers_wallet_pass AFTER UPDATE OF tier ON member_tiers
  FOR EACH ROW WHEN (OLD.tier IS DISTINCT FROM NEW.tier) EXECUTE FUNCTION wallet_pass_touch();
-- the name on the card, and a suspension or deletion (the pass is voided)
CREATE TRIGGER members_wallet_pass AFTER UPDATE OF name, status ON members
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION wallet_pass_touch();

-- ---------------------------------------------------------------------------
-- 5. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON wallet_passes TO loyalty_service;
REVOKE DELETE, TRUNCATE ON wallet_passes FROM loyalty_service;
GRANT SELECT, INSERT, UPDATE, DELETE ON apple_pass_devices, apple_pass_registrations TO loyalty_service;
REVOKE TRUNCATE ON apple_pass_devices, apple_pass_registrations FROM loyalty_service;
