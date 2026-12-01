import type { RewardValueRow, SetRewardValueRequest } from "@/src/contract/api";
import { REWARD_IDS, REWARDS, type RewardId } from "@/src/data/rules";

import { withTransaction, type Queryable } from "../../db/tx";
import { currentRewardValues } from "../../domain/rewards";
import { staffRefs } from "../../domain/staff";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { z } from "../../lib/validate";
import { auditOrigin, requireReason, zReasonInput, type AdminRoutes } from "./shared";

/**
 * What each reward is worth in pesos (Gestión → Premios). The cerezas a reward costs are a
 * programme rule (`REWARDS`); its menu price (tax included) and its cost live only in
 * `reward_values`, append-only: setting a value inserts a new row, and the newest one is in force.
 * Past redemptions keep the value copied onto them when their cerezas left the balance.
 *
 * A value whose newest row has no author is the seed of migration 0002: `provisional`. Saving it,
 * even unchanged, takes the mark away.
 */

/** `reward_values.menu_price_cop` is checked to be at most this by the database. */
export const REWARD_PRICE_MAX_COP = 5_000_000;

const rewardParams: z.ZodType<{ id: RewardId }> = z.strictObject({ id: z.enum(REWARD_IDS as [RewardId, ...RewardId[]]) });

const setBody = z.strictObject({
  menuPriceCop: z.number().int().min(1).max(REWARD_PRICE_MAX_COP),
  costCop: z.number().int().min(0).max(REWARD_PRICE_MAX_COP).nullable(),
  reason: zReasonInput,
}) satisfies z.ZodType<SetRewardValueRequest, unknown>;

async function rewardValueRows(db: Queryable): Promise<RewardValueRow[]> {
  const values = await currentRewardValues(db);
  const authors = await staffRefs(db, [...values.values()].map((value) => value.setBy));
  return REWARDS.flatMap((reward): RewardValueRow[] => {
    const value = values.get(reward.id);
    if (!value) return [];
    return [
      {
        rewardId: reward.id,
        points: reward.points,
        menuPriceCop: value.menuPriceCop,
        costCop: value.costCop,
        provisional: value.setBy === null,
        updatedAt: value.at.toISOString(),
        updatedBy: value.setBy === null ? null : (authors.get(value.setBy) ?? { id: value.setBy, name: "" }),
      },
    ];
  });
}

export function registerRewardRoutes(routes: AdminRoutes): void {
  // names nobody: no audit row
  routes.handle("admin.listRewardValues", {}, async ({ ctx }) => ({ items: await rewardValueRows(ctx.db) }));

  routes.handle("admin.setRewardValue", { params: rewardParams, body: setBody }, async ({ staff, params, body, ctx, now, request }) => {
    const reason = requireReason(body.reason);
    await withTransaction(ctx.db, async (trx) => {
      await trx
        .insertInto("reward_values")
        .values({ reward_id: params.id, menu_price_cop: body.menuPriceCop, cost_cop: body.costCop, note: reason, set_by: staff.id, created_at: now })
        .execute();
      await audit(trx, {
        ...auditOrigin(staff, request),
        action: "reward.value_set",
        target: { type: "reward", id: params.id },
        details: { rewardId: params.id, menuPriceCop: body.menuPriceCop, costCop: body.costCop, reason },
      });
    });
    const reward = (await rewardValueRows(ctx.db)).find((row) => row.rewardId === params.id);
    if (!reward) throw apiError("internal");
    return { reward };
  });
}
