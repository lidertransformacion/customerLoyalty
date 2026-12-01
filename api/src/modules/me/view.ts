import type { MemberView } from "@/src/contract/api";

import { settleRedemptions } from "../../domain/redemptions";
import { buildMemberView } from "../../domain/views";
import type { AppContext } from "../../http/context";

/**
 * The member as their app sees them right now: the answer of sign-up, sign-in, `GET /me` and of
 * every member mutation.
 *
 * A hold whose ten minutes ran out is settled first (its cerezas go back), so the balance in the
 * answer is never short by a reward nobody is waiting for. That costs one indexed read when there
 * is nothing to settle, which is almost always. Call it after the transaction that changed the
 * member, never inside it.
 */
export async function memberViewNow(ctx: AppContext, memberId: string, now: Date): Promise<MemberView> {
  await settleRedemptions(ctx.db, memberId, now);
  return buildMemberView(ctx.db, memberId, { now, flags: await ctx.flags.all() });
}
