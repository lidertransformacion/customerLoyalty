-- 0021 · 29-Dec (QA of 28-Dec, Felipe): an order has a stage between «Recibido» and «Listo».
--
--   1. orders.accepted_at / accepted_by: the bar pressed «Empezar»: the member reads «En preparación»
--      only then (before, the app said so from the moment the order arrived).
--   2. The member may call off an order the bar has not accepted (`cancel_reason = 'member'`,
--      `cancelled_by` stays null: it is not staff).
--   3. An order still `received` from an earlier business day closes by itself the next time anyone
--      looks at it (`cancel_reason = 'expired'`, actor `system`), so a test order of another day never
--      reads «En preparación» for weeks.
--
-- order_events: new kinds and a `system` actor without an id. Append-only as before.

ALTER TABLE orders
  ADD COLUMN accepted_at timestamptz,
  ADD COLUMN accepted_by uuid REFERENCES staff_users(id);
ALTER TABLE orders ADD CONSTRAINT orders_accepted_pair CHECK ((accepted_at IS NULL) = (accepted_by IS NULL));

ALTER TABLE orders DROP CONSTRAINT orders_cancel_reason_check;
ALTER TABLE orders ADD CONSTRAINT orders_cancel_reason_check
  CHECK (cancel_reason IN ('member_left', 'unavailable', 'duplicate', 'mistake', 'other', 'member', 'expired'));

ALTER TABLE order_events DROP CONSTRAINT order_events_kind_check;
ALTER TABLE order_events ADD CONSTRAINT order_events_kind_check
  CHECK (kind IN ('created', 'accepted', 'delivered', 'returned', 'cancelled', 'expired', 'printed', 'reprinted', 'print_failed'));
ALTER TABLE order_events DROP CONSTRAINT order_events_actor_type_check;
ALTER TABLE order_events ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE order_events ADD CONSTRAINT order_events_actor_type_check CHECK (actor_type IN ('member', 'staff', 'system'));
ALTER TABLE order_events ADD CONSTRAINT order_events_actor_id_shape CHECK ((actor_type = 'system') = (actor_id IS NULL));

-- the sweep of stale orders looks for open ones by business day
CREATE INDEX orders_open_by_day ON orders (business_date) WHERE status = 'received';
