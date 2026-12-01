-- Brújula, migration 0004: orders from the menu and the comandas board of our own stores.
-- Forward only. Additive for a build written against 0003.
--
--   1. the printer of each store's bar (stores.printer_*), set from the board by a lead or the admin.
--   2. orders: what a signed-in member sends from the menu to a pilot store. Mutable state (received,
--      delivered, cancelled, back to received), never deleted. An order moves no cerezas: the till
--      charges it and the counter registers the purchase as always.
--   3. order_lines: what was asked for, as the menu showed it. Written once with the order.
--   4. order_events: every change of an order, append-only (who, when, what).
--   5. order_counters: the short code of the day («A-27»), one counter per store per business day.
--   6. grants for loyalty_service (0003): read and write orders and counters; only insert lines and events.
--
-- The member's first name is not copied onto the order: the board reads it from members.name, so a
-- deleted account (name null) leaves no name behind on its old orders.
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the printer of the bar
-- ---------------------------------------------------------------------------

ALTER TABLE stores
  -- an address on the shop's network: four numbers or a host name, optional port; never a URL
  ADD COLUMN printer_ip text CHECK (printer_ip IS NULL OR (char_length(printer_ip) <= 80 AND printer_ip ~ '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{2,5})?$')),
  ADD COLUMN printer_paper text NOT NULL DEFAULT '80' CHECK (printer_paper IN ('58', '80')),
  ADD COLUMN printer_updated_at timestamptz,
  ADD COLUMN printer_updated_by uuid REFERENCES staff_users(id);

-- ---------------------------------------------------------------------------
-- 2. orders
-- ---------------------------------------------------------------------------

CREATE TABLE order_counters (
  store_id       text NOT NULL REFERENCES stores(id),
  business_date  date NOT NULL,
  last_seq       integer NOT NULL CHECK (last_seq BETWEEN 1 AND 2376),
  PRIMARY KEY (store_id, business_date)
);

CREATE TABLE orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id         uuid NOT NULL REFERENCES members(id),
  store_id          text NOT NULL REFERENCES stores(id),
  business_date     date NOT NULL,
  -- the n-th order of the store's business day, and its code: A-1 … A-99, B-1 … (ORDER_CODE_LETTERS)
  seq               integer NOT NULL CHECK (seq BETWEEN 1 AND 2376),
  code              text NOT NULL CHECK (code ~ '^[A-HJ-NP-Z]-[1-9][0-9]?$'),
  mode              text NOT NULL CHECK (mode IN ('pickup', 'table')),
  table_number      smallint CHECK (table_number BETWEEN 1 AND 999),
  -- at menu price, informative: the till charges what Odoo says
  total_cop         integer NOT NULL CHECK (total_cop >= 0),
  status            text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'delivered', 'cancelled')),
  idempotency_key   uuid NOT NULL,
  -- SHA-256 of the request as sent: the same key with another body is refused
  request_hash      bytea NOT NULL CHECK (octet_length(request_hash) = 32),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  delivered_at      timestamptz,
  delivered_by      uuid REFERENCES staff_users(id),
  cancelled_at      timestamptz,
  cancelled_by      uuid REFERENCES staff_users(id),
  cancel_reason     text CHECK (cancel_reason IN ('member_left', 'unavailable', 'duplicate', 'mistake', 'other')),
  cancel_note       text CHECK (cancel_note IS NULL OR char_length(cancel_note) BETWEEN 1 AND 200),
  printed_at        timestamptz,
  printed_by        uuid REFERENCES staff_users(id),
  print_count       integer NOT NULL DEFAULT 0 CHECK (print_count >= 0),
  CHECK ((mode = 'table') = (table_number IS NOT NULL)),
  CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)),
  CHECK (status = 'cancelled' OR (cancel_reason IS NULL AND cancel_note IS NULL AND cancelled_by IS NULL)),
  CHECK (cancel_reason IS DISTINCT FROM 'other' OR cancel_note IS NOT NULL),
  UNIQUE (store_id, business_date, seq),
  UNIQUE (store_id, business_date, code),
  UNIQUE (member_id, idempotency_key)
);
CREATE TRIGGER orders_touch BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
-- an order is never removed: a mistake is cancelled
CREATE TRIGGER orders_no_delete BEFORE DELETE ON orders FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER orders_no_truncate BEFORE TRUNCATE ON orders FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
-- what an order is about never changes after it is sent
CREATE FUNCTION orders_guard_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.member_id <> OLD.member_id OR NEW.store_id <> OLD.store_id OR NEW.business_date <> OLD.business_date
     OR NEW.seq <> OLD.seq OR NEW.code <> OLD.code OR NEW.mode <> OLD.mode
     OR NEW.table_number IS DISTINCT FROM OLD.table_number OR NEW.total_cop <> OLD.total_cop
     OR NEW.idempotency_key <> OLD.idempotency_key OR NEW.request_hash <> OLD.request_hash OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an order keeps what it was sent with; only its status and printing change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER orders_identity_guard BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_guard_identity();

-- the member's open orders (the cap), the board of a store (open ones, and the day's)
CREATE INDEX orders_member_open ON orders (member_id) WHERE status = 'received';
CREATE INDEX orders_member_recent ON orders (member_id, created_at DESC);
CREATE INDEX orders_store_open ON orders (store_id, created_at) WHERE status = 'received';
CREATE INDEX orders_store_day ON orders (store_id, business_date, created_at);

-- ---------------------------------------------------------------------------
-- 3. order_lines (written once)
-- ---------------------------------------------------------------------------

CREATE TABLE order_lines (
  order_id        uuid NOT NULL REFERENCES orders(id),
  position        smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
  item_id         text NOT NULL CHECK (item_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  size            text CHECK (size IS NULL OR char_length(size) BETWEEN 1 AND 40),
  quantity        smallint NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  unit_price_cop  integer NOT NULL CHECK (unit_price_cop BETWEEN 0 AND 2000000),
  note            text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 80),
  PRIMARY KEY (order_id, position)
);
CREATE TRIGGER order_lines_append_only BEFORE UPDATE OR DELETE ON order_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_lines_no_truncate BEFORE TRUNCATE ON order_lines
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 4. order_events (append-only)
-- ---------------------------------------------------------------------------

CREATE TABLE order_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id),
  at          timestamptz NOT NULL DEFAULT now(),
  kind        text NOT NULL CHECK (kind IN ('created', 'delivered', 'returned', 'cancelled', 'printed', 'reprinted', 'print_failed')),
  actor_type  text NOT NULL CHECK (actor_type IN ('member', 'staff')),
  actor_id    uuid NOT NULL,
  -- references and reason codes, never personal values
  details     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX order_events_order ON order_events (order_id, id);
CREATE TRIGGER order_events_append_only BEFORE UPDATE OR DELETE ON order_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_events_no_truncate BEFORE TRUNCATE ON order_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------------
-- 5. grants (the service role of 0003)
-- ---------------------------------------------------------------------------

-- The default privileges of 0003 already gave the new tables SELECT, INSERT, UPDATE, DELETE. Said
-- again here so the grants do not depend on which role ran 0003, then narrowed.
GRANT SELECT, INSERT, UPDATE ON orders, order_counters TO loyalty_service;
GRANT SELECT, INSERT ON order_lines, order_events TO loyalty_service;
REVOKE DELETE, TRUNCATE ON orders, order_counters FROM loyalty_service;
REVOKE UPDATE, DELETE, TRUNCATE ON order_lines, order_events FROM loyalty_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO loyalty_service;
