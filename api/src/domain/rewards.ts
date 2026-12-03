import type { PointsExposure } from "@/src/contract/api";
import { OBSERVED_VALUE_MIN_REDEMPTIONS, PAID_REWARDS, type RewardId } from "@/src/data/rules";

import type { Queryable } from "../db/tx";

/**
 * What a reward is worth in pesos. The cerezas a reward costs are a programme rule
 * (`REWARDS` in `src/data/rules.ts`); its menu price and its cost live only in the database
 * (`reward_values`, append-only, the newest row per reward in force), because the cost never
 * reaches the member's browser.
 *
 * A redemption copies the value in force when its cerezas leave the balance (`value_cop`,
 * `cost_cop`), so a later price never rewrites history.
 */

export type RewardValue = {
  menuPriceCop: number;
  costCop: number | null;
  /** Null: the seed of migration 0002, which nobody confirmed. The panel prints "provisional". */
  setBy: string | null;
  at: Date;
};

/** The value in force for each reward that has one (0002 seeds all three). */
export async function currentRewardValues(db: Queryable): Promise<Map<RewardId, RewardValue>> {
  const rows = await db.selectFrom("reward_values_current").selectAll().execute();
  return new Map(
    rows.map((row) => [row.reward_id, { menuPriceCop: row.menu_price_cop, costCop: row.cost_cop, setBy: row.set_by, at: row.created_at }]),
  );
}

/** The value one reward has now, for the snapshot on a redemption. Null fields when it has none. */
export async function rewardValueNow(db: Queryable, rewardId: RewardId): Promise<{ valueCop: number | null; costCop: number | null }> {
  const row = await db
    .selectFrom("reward_values_current")
    .select(["menu_price_cop", "cost_cop"])
    .where("reward_id", "=", rewardId)
    .executeTakeFirst();
  return { valueCop: row?.menu_price_cop ?? null, costCop: row?.cost_cop ?? null };
}

/**
 * "Exposición máxima": the most the cerezas in circulation could cost if every one were spent on
 * the reward that gives the most pesos per cereza. Never shown as debt, and no expected-redemption
 * factor is applied.
 *
 * - `menuCopPerCereza`: max over rewards of `menuPriceCop / points`; `referenceRewardId` is that reward.
 * - `costCopPerCereza`: max over rewards of `costCop / points`; null until EVERY reward has a cost.
 * - `observedMenuCopPerCereza`: `valueCop / cerezas` of delivered redemptions; null under
 *   `OBSERVED_VALUE_MIN_REDEMPTIONS` of them.
 * - `provisional`: some reward has no value, or is still on the seed nobody confirmed.
 * Peso amounts are rounded to whole pesos; the per-cereza rates are not rounded.
 */
export function exposureOf(
  outstanding: number,
  values: ReadonlyMap<RewardId, Pick<RewardValue, "menuPriceCop" | "costCop" | "setBy">>,
  observed: { valueCop: number; cerezas: number; redemptions: number },
): PointsExposure {
  let referenceRewardId: RewardId | null = null;
  let menuCopPerCereza: number | null = null;
  let costCopPerCereza: number | null = null;
  let everyCost = true;
  let provisional = false;

  // a free reward (the welcome) is not bought with cerezas: it has no rate per cereza
  for (const reward of PAID_REWARDS) {
    const value = values.get(reward.id);
    if (!value) {
      provisional = true;
      everyCost = false;
      continue;
    }
    if (value.setBy === null) provisional = true;
    const menuRate = value.menuPriceCop / reward.points;
    if (menuCopPerCereza === null || menuRate > menuCopPerCereza) {
      menuCopPerCereza = menuRate;
      referenceRewardId = reward.id;
    }
    if (value.costCop === null) everyCost = false;
    else {
      const costRate = value.costCop / reward.points;
      if (costCopPerCereza === null || costRate > costCopPerCereza) costCopPerCereza = costRate;
    }
  }
  if (!everyCost) costCopPerCereza = null;

  const observedMenuCopPerCereza =
    observed.redemptions >= OBSERVED_VALUE_MIN_REDEMPTIONS && observed.cerezas > 0 ? observed.valueCop / observed.cerezas : null;

  return {
    cerezasOutstanding: outstanding,
    referenceRewardId,
    menuCopPerCereza,
    costCopPerCereza,
    maxAtMenuCop: menuCopPerCereza === null ? null : Math.round(outstanding * menuCopPerCereza),
    maxAtCostCop: costCopPerCereza === null ? null : Math.round(outstanding * costCopPerCereza),
    observedMenuCopPerCereza,
    provisional,
  };
}
