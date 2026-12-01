import { requiredLevelForReward, rewardById } from "@/src/data/rules";

import { withMemberLock } from "../../db/tx";
import { assertStoreOpen } from "../../domain/purchases";
import { consumeRedemption } from "../../domain/redemptions";
import { redemptionsFrozen, toRedemptionView } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { counterMemberView, memberNow, storeOf } from "./view";

/**
 * `POST /counter/redemptions/consume`: the counter hands over the reward the member is holding.
 *
 * The cerezas left the balance when the member held the reward; handing it over writes no ledger
 * row. Refusals, in this order:
 *   `400 member_ref_invalid` / `410 member_ref_expired`
 *   `403 account_suspended`
 *   `404 not_found`               no such redemption for THIS member (somebody else's reads the same)
 *   `409 redemption_not_active`   already handed over by another till, released, or out of time
 *   `403 verification_required`   the member is below the level the reward asks for
 *   `403 redemptions_frozen`      inside the 24 hours after a counter password reset
 *   `403 self_redemption_blocked` the account has this staff member's own cedula (rule version 2)
 *   `403 store_not_pilot`         the store is not active in the pilot (0003, after the replay)
 *
 * The same cashier at the same store sending the same redemption again gets the first answer
 * again: the route has no Idempotency-Key, and a lost answer must not read as "it failed" when
 * the member's cerezas are already spent.
 */
export const consumeHeldRedemption: Handler<"counter.consumeRedemption"> = async ({ staff, storeId, body, ctx, now, request }) => {
  const ref = ctx.tokens.verifyMemberRef(body.memberRef, { staffId: staff.id, storeId }, now);
  // a reward is claimed with the app's QR: a member found through their Wallet card shows the app (schema 10)
  if (ref.card) throw apiError("card_code_not_for_redeem");
  const store = await storeOf(ctx.db, storeId);
  const flags = await ctx.flags.all();

  return withMemberLock(ctx.db, ref.memberId, async (trx, member) => {
    if (member.status !== "active") throw apiError("account_suspended");
    const held = await trx
      .selectFrom("redemptions")
      .selectAll()
      .where("id", "=", body.redemptionId)
      .where("member_id", "=", member.id)
      .executeTakeFirst();
    if (!held) throw apiError("not_found");

    if (held.status === "consumed" && held.consumed_by === staff.id && held.consumed_store_id === store.id) {
      return { redemption: toRedemptionView(held), member: await counterMemberView(trx, member, store, now, flags) };
    }

    // no reward leaves a store that is not in the pilot, like no purchase is registered there
    assertStoreOpen(store);

    if (held.status === "held" && held.expires_at > now) {
      const reward = rewardById(held.reward_id);
      const requiredLevel = reward ? requiredLevelForReward(reward) : 2;
      if (member.verification_level < requiredLevel) {
        throw apiError("verification_required", { details: { requiredLevel, currentLevel: member.verification_level } });
      }
      if (redemptionsFrozen(member, now) && member.redemptions_frozen_until) {
        throw apiError("redemptions_frozen", { details: { until: member.redemptions_frozen_until.toISOString() } });
      }
    }

    // settles a hold that ran out, then `409 redemption_not_active` for anything that is not waiting;
    // `403 self_redemption_blocked` when the account is the one with this staff member's own cedula
    const consumed = await consumeRedemption(trx, member.id, held.id, { staffId: staff.id, storeId: store.id, now, staffCedulaHmac: staff.cedulaHmac });
    await audit(trx, {
      action: "redemption.consumed",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "redemption", id: consumed.id },
      storeId: store.id,
      ...requestOrigin(request),
      details: { memberId: member.id, rewardId: consumed.reward_id, cost: consumed.cost, identifiedBy: ref.identifiedBy },
    });
    return { redemption: toRedemptionView(consumed), member: await counterMemberView(trx, await memberNow(trx, member.id), store, now, flags) };
  });
};
