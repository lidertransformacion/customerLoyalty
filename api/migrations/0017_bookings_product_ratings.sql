-- Brújula, migration 0017: «Reservas» and «Califica nuestros productos».
-- Forward only. Additive for a build written against 0016.
--
--   1. the `bookings` flag, on.
--   2. bookings: a table held from the app, at a house, now, for a few people. The house holds it
--      `BOOKING_HOLD_MINUTES` (hold_until, the server's clock). Only its status moves (booked →
--      cancelled, once); what it is about never changes and a row is never deleted.
--   3. product_ratings: one to five stars for a product of the menu, with an optional word.
--      Append-only: rating again is a new row and the newest one counts. Never an alert, never
--      sent to the model.
--   4. grants for loyalty_service (0003): bookings SELECT, INSERT, UPDATE; product_ratings
--      SELECT, INSERT; never DELETE nor TRUNCATE.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the flag
-- ---------------------------------------------------------------------------

INSERT INTO feature_flags (key, enabled) VALUES ('bookings', true) ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. bookings
-- ---------------------------------------------------------------------------

CREATE TABLE bookings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id     uuid NOT NULL REFERENCES members(id),
  store_id      text NOT NULL REFERENCES stores(id),
  -- coworking and the meeting room are on their way: a new kind is a new migration
  kind          text NOT NULL CHECK (kind IN ('table')),
  people        smallint NOT NULL CHECK (people BETWEEN 1 AND 12),
  status        text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'cancelled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- the table waits until then; past it the booking is simply over
  hold_until    timestamptz NOT NULL,
  cancelled_at  timestamptz,
  CONSTRAINT bookings_hold_after_creation CHECK (hold_until > created_at),
  CONSTRAINT bookings_cancelled_shape CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

-- the member's open booking (the cap) and their recent ones; the board of a store
CREATE INDEX bookings_member_recent ON bookings (member_id, created_at DESC);
CREATE INDEX bookings_store_recent ON bookings (store_id, created_at DESC);

-- a booking is never removed: a change of mind is a cancellation
CREATE TRIGGER bookings_no_delete BEFORE DELETE ON bookings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER bookings_no_truncate BEFORE TRUNCATE ON bookings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- what a booking is about never changes after it is made; only its status (once) does
CREATE FUNCTION bookings_guard_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.store_id <> OLD.store_id OR NEW.kind <> OLD.kind
     OR NEW.people <> OLD.people OR NEW.created_at <> OLD.created_at OR NEW.hold_until <> OLD.hold_until THEN
    RAISE EXCEPTION 'a booking keeps what it was made with; only its status changes'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'cancelled' AND (NEW.status <> OLD.status OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at) THEN
    RAISE EXCEPTION 'a cancelled booking stays cancelled' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bookings_identity_guard BEFORE UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION bookings_guard_identity();

-- ---------------------------------------------------------------------------
-- 3. product_ratings
-- ---------------------------------------------------------------------------

CREATE TABLE product_ratings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   uuid NOT NULL REFERENCES members(id),
  -- the menu's own id for the product (`ORDER_ITEM_ID_PATTERN`), as order_lines keeps it
  item_id     text NOT NULL CHECK (item_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  rating      smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     text CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 280),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- the member's newest rating of each product, and their day's count
CREATE INDEX product_ratings_member_item ON product_ratings (member_id, item_id, created_at DESC);
CREATE INDEX product_ratings_member_recent ON product_ratings (member_id, created_at DESC);

CREATE TRIGGER product_ratings_append_only BEFORE UPDATE OR DELETE ON product_ratings
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER product_ratings_no_truncate BEFORE TRUNCATE ON product_ratings
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 4. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE ON bookings TO loyalty_service;
REVOKE DELETE, TRUNCATE ON bookings FROM loyalty_service;
GRANT SELECT, INSERT ON product_ratings TO loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON product_ratings FROM loyalty_service;
