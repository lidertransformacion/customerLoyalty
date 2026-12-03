-- Brújula, migration 0012: the welcome experience.
-- Forward only. Additive for a build written against 0011.
--
-- «Tu primera experiencia de café premium»: a very select coffee only for members. Every member
-- takes it once, free (0 cerezas, `REWARDS` in src/data/rules.ts, reward id `welcome`), and it is
-- handed over at the counter like any other reward.
--
--   1. redemptions and reward_values accept the reward id `welcome`.
--   2. redemptions: a cost of 0 cerezas, only for the welcome (a free hold writes no ledger row:
--      cereza_ledger keeps refusing a row that moves nothing).
--   3. redemptions: one delivered, not voided, welcome per member (`redemptions_once_per_member`).
--      A void opens it again, the way it gives cerezas back for any other reward.
--   4. reward_values: what the welcome is worth in pesos. PLACEHOLDER, nobody confirmed it
--      (`set_by` null: the panel prints "provisional"); Santiago sets the real price in Gestión.
-- No new table, so no new grants: loyalty_service keeps what 0003 gave it on both tables, and
-- reward_values stays append-only (its triggers are untouched).
-- The runner wraps this file in one transaction.

-- ---------------------------------------------------------------------------
-- 1. the reward id
-- ---------------------------------------------------------------------------

ALTER TABLE redemptions DROP CONSTRAINT redemptions_reward_id_check;
ALTER TABLE redemptions ADD CONSTRAINT redemptions_reward_id_check
  CHECK (reward_id IN ('welcome','cappuccino','invite','bagPaz'));

ALTER TABLE reward_values DROP CONSTRAINT reward_values_reward_id_check;
ALTER TABLE reward_values ADD CONSTRAINT reward_values_reward_id_check
  CHECK (reward_id IN ('welcome','cappuccino','invite','bagPaz'));

-- ---------------------------------------------------------------------------
-- 2. a free reward costs 0 cerezas; every other one still costs something
-- ---------------------------------------------------------------------------

ALTER TABLE redemptions DROP CONSTRAINT redemptions_cost_check;
ALTER TABLE redemptions ADD CONSTRAINT redemptions_cost_check
  CHECK (cost > 0 OR (cost = 0 AND reward_id = 'welcome'));

-- ---------------------------------------------------------------------------
-- 3. once per member
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX redemptions_once_per_member ON redemptions (member_id)
  WHERE reward_id = 'welcome' AND status = 'consumed' AND voided_at IS NULL;

-- ---------------------------------------------------------------------------
-- 4. what it is worth (placeholder)
-- ---------------------------------------------------------------------------

INSERT INTO reward_values (reward_id, menu_price_cop, note) VALUES
  ('welcome', 16000, 'Placeholder: café de bienvenida, precio por confirmar (Santiago)');
