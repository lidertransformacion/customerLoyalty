-- Brújula, migration 0013: «Pide y recoge», order ahead to go.
-- Forward only. Additive for a build written against 0012.
--
-- A signed-in member sends an order from wherever they are to the store they choose, to collect it
-- in to-go cups at a time they choose. No delivery. It is one more mode of the orders of 0004: the
-- same board, the same caps, payment at the till, no cerezas.
--
--   1. orders.mode accepts `togo`.
--   2. orders.pickup_at: when the member will be at the counter. Set by the server from its own
--      clock (`now() + ORDER_PICKUP_MINUTES`, src/data/rules.ts); present for `togo` and only for it,
--      and never before the order was sent nor more than two hours after.
--   3. orders_guard_identity: pickup_at, like the rest of what an order was sent with, never changes.
-- No new table and no new column anyone but the API writes, so no new grants: loyalty_service keeps
-- SELECT, INSERT, UPDATE on orders (0004) and still has no DELETE or TRUNCATE.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the mode
-- ---------------------------------------------------------------------------

ALTER TABLE orders DROP CONSTRAINT orders_mode_check;
ALTER TABLE orders ADD CONSTRAINT orders_mode_check CHECK (mode IN ('pickup', 'table', 'togo'));

-- ---------------------------------------------------------------------------
-- 2. when it is collected
-- ---------------------------------------------------------------------------

ALTER TABLE orders ADD COLUMN pickup_at timestamptz;
ALTER TABLE orders ADD CONSTRAINT orders_pickup_at_togo CHECK ((mode = 'togo') = (pickup_at IS NOT NULL));
ALTER TABLE orders ADD CONSTRAINT orders_pickup_at_window
  CHECK (pickup_at IS NULL OR (pickup_at > created_at AND pickup_at <= created_at + interval '2 hours'));

-- ---------------------------------------------------------------------------
-- 3. what an order is about never changes after it is sent (0004, plus pickup_at)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION orders_guard_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.store_id <> OLD.store_id OR NEW.business_date <> OLD.business_date
     OR NEW.seq <> OLD.seq OR NEW.code <> OLD.code OR NEW.mode <> OLD.mode
     OR NEW.table_number IS DISTINCT FROM OLD.table_number OR NEW.total_cop <> OLD.total_cop
     OR NEW.pickup_at IS DISTINCT FROM OLD.pickup_at
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.request_hash <> OLD.request_hash OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an order keeps what it was sent with; only its status and printing change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
