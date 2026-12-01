import { withMemberLock } from "../../db/tx";
import { holdRedemption, releaseRedemption, settleRedemptions } from "../../domain/redemptions";
import { toRedemptionView } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { memberViewNow } from "./view";

/**
 * The member's side of a redemption: hold a reward, or change their mind. The state machine, the
 * gates (verification level per reward, the freeze after a counter reset, one hold at a time, the
 * balance) and the idempotent replay live in `domain/redemptions.ts`; this file locks the member,
 * calls it and writes the audit row of what the member did.
 *
 * Both routes settle a hold whose time ran out BEFORE their own transaction. Inside it the
 * domain would settle it too, but a refusal that follows (too few cerezas, not active any more)
 * rolls the transaction back and the expiry with it; settled first, the cerezas are back whatever
 * the answer is.
 */

/** `POST /me/redemptions` with an `Idempotency-Key`. The same key again returns the first hold and takes nothing. */
export const createRedemption: Handler<"me.createRedemption"> = async ({ member, body, idempotencyKey, ctx, now, request }) => {
  await settleRedemptions(ctx.db, member.id, now);

  const redemption = await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    const held = await holdRedemption(trx, locked, { rewardId: body.rewardId, idempotencyKey, now });
    if (!held.replayed) {
      await audit(trx, {
        action: "redemption.held",
        actor: { type: "member", id: locked.id },
        target: { type: "redemption", id: held.redemption.id },
        ...requestOrigin(request),
        details: { memberId: locked.id, rewardId: held.redemption.reward_id, cost: held.redemption.cost, expiresAt: held.redemption.expires_at.toISOString() },
      });
    }
    return held.redemption;
  });

  return { redemption: toRedemptionView(redemption), member: await memberViewNow(ctx, member.id, now) };
};

/** `DELETE /me/redemptions/:id`: the member's own held reward; the cerezas go back. Open even while `redeem` is off. */
export const cancelRedemption: Handler<"me.cancelRedemption"> = async ({ member, params, ctx, now, request }) => {
  await settleRedemptions(ctx.db, member.id, now);

  const redemption = await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    const released = await releaseRedemption(trx, locked.id, params.id, now);
    await audit(trx, {
      action: "redemption.released",
      actor: { type: "member", id: locked.id },
      target: { type: "redemption", id: released.id },
      ...requestOrigin(request),
      details: { memberId: locked.id, rewardId: released.reward_id, cost: released.cost },
    });
    return released;
  });

  return { redemption: toRedemptionView(redemption), member: await memberViewNow(ctx, member.id, now) };
};
