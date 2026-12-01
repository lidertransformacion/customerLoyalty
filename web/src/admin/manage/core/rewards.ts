import type { RewardValueRow, SetRewardValueRequest } from "@/src/contract/api";
import { REWARD_IDS, type RewardId } from "@/src/data/rules";

import { cleanLine, hasIssues, parseWhole, type Checked, type Issues } from "./forms";

/**
 * Premios: what each reward is worth in pesos. The menu price (tax included) and the recipe cost,
 * with a reason; every save is a new row. The cerezas a reward costs are not edited here.
 */

export type RewardField = "menuPriceCop" | "costCop" | "reason";

export const REWARD_FIELD_PATHS: Readonly<Record<RewardField, readonly string[]>> = {
  menuPriceCop: ["menuPriceCop"],
  costCop: ["costCop"],
  reason: ["reason"],
};

export type RewardDraft = { menuPriceCop: string; costCop: string; reason: string };

/** A sanity bound for a typed peso value: nothing the house hands over costs a million. */
export const REWARD_MAX_COP = 1_000_000;

/** The API's `requireReason`: five characters at least, 280 at most. */
export const REASON_MIN = 5;
export const REASON_MAX = 280;

export function draftFromReward(row: RewardValueRow): RewardDraft {
  return {
    menuPriceCop: String(row.menuPriceCop),
    costCop: row.costCop === null ? "" : String(row.costCop),
    reason: "",
  };
}

export function checkReward(draft: RewardDraft): Checked<SetRewardValueRequest, RewardField> {
  const issues: Issues<RewardField> = {};
  const menu = draft.menuPriceCop.trim() ? parseWhole(draft.menuPriceCop) : null;
  if (!draft.menuPriceCop.trim()) issues.menuPriceCop = "required";
  else if (menu === null) issues.menuPriceCop = "invalid";
  else if (menu < 1 || menu > REWARD_MAX_COP) issues.menuPriceCop = "out_of_range";
  let cost: number | null = null;
  if (draft.costCop.trim()) {
    cost = parseWhole(draft.costCop);
    if (cost === null) issues.costCop = "invalid";
    else if (cost > REWARD_MAX_COP) issues.costCop = "out_of_range";
  }
  const reason = cleanLine(draft.reason);
  if (!reason) issues.reason = "required";
  else if (reason.length < REASON_MIN) issues.reason = "invalid";
  else if (reason.length > REASON_MAX) issues.reason = "too_long";
  if (hasIssues(issues) || menu === null) return { ok: false, issues };
  return { ok: true, value: { menuPriceCop: menu, costCop: cost, reason } };
}

/** The rewards in the order of the program (cappuccino, invite, PAZ bag), whatever order they arrive in. */
export function sortRewards(rows: readonly RewardValueRow[]): RewardValueRow[] {
  const order = (id: RewardId) => {
    const index = REWARD_IDS.indexOf(id);
    return index < 0 ? REWARD_IDS.length : index;
  };
  return [...rows].sort((a, b) => order(a.rewardId) - order(b.rewardId));
}

/** Pesos per cereza at menu price, for the line under each reward. */
export function pesosPerCereza(row: RewardValueRow): number {
  return row.points > 0 ? row.menuPriceCop / row.points : 0;
}
