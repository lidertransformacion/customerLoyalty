import type { CounterMemberView, StaffRole } from "@/src/contract/api";
import type { Flags } from "@/src/contract/flags";
import { levelHeld, placeStampKey } from "@/src/data/rules";

import type { Queryable } from "../../db/tx";
import type { MemberRow, StoreRow } from "../../db/types";
import { countPurchasesOn, type ReversalCaller } from "../../domain/purchases";
import { activeRedemption, redemptionsOn, welcomeAvailable } from "../../domain/redemptions";
import { liveStamps } from "../../domain/stamps";
import { heldTier } from "../../domain/tiers";
import { counterName, memberCanRedeem, redemptionsFrozen, rewardViews, toRedemptionView } from "../../domain/views";
import { apiError } from "../../lib/errors";
import { businessDate } from "../../lib/time";

/** The store the session works at, whole: the pilot mark, the market and the time zone decide things here. */
export async function storeOf(db: Queryable, storeId: string): Promise<StoreRow> {
  const store = await db.selectFrom("stores").selectAll().where("id", "=", storeId).executeTakeFirst();
  // the door saw it a moment ago; gone since then means closed
  if (!store) throw apiError("store_scope");
  return store;
}

/** Who is acting, as the purchase helpers ask for it (`reversalWindow`, `toPurchaseViews`). */
export function callerOf(staff: { id: string; role: StaffRole }, storeId: string): ReversalCaller {
  return { id: staff.id, role: staff.role, storeId };
}

/** The member row as it is now. After a write in the same transaction the row the lock returned is stale. */
export async function memberNow(db: Queryable, memberId: string): Promise<MemberRow> {
  return db.selectFrom("members").selectAll().where("id", "=", memberId).executeTakeFirstOrThrow();
}

/**
 * The member as the counter sees them: enough to greet and to act, nothing to copy down. No id,
 * no full name, no cedula beyond the last four digits.
 *
 * `level` is the level held today (one step down after 90 days without a purchase), which is the
 * one that decides what the barista offers. Queries run one after the other because `db` is
 * often the transaction that just wrote.
 *
 * `rewards` (0002) are the rewards as the till may start them: `feature_off` while either `redeem`
 * or `counter_redeem` is off, `hold_active` while a reward from the app waits (hand that one over).
 * The daily cap is not a `RewardBlock`: the page compares `redeemedToday` with
 * `MEMBER_DAILY_REDEMPTIONS` (voided ones count).
 */
export async function counterMemberView(
  db: Queryable,
  member: MemberRow,
  store: Pick<StoreRow, "id" | "timezone">,
  now: Date,
  flags: Flags,
): Promise<CounterMemberView> {
  const stamps = await liveStamps(db, member.id);
  const today = businessDate(now, store.timezone);
  const purchasesToday = await countPurchasesOn(db, member.id, today);
  const held = await activeRedemption(db, member.id, now);
  const redeemedToday = await redemptionsOn(db, member.id, today, store.timezone);
  const welcome = await welcomeAvailable(db, member.id);
  const placeKey = placeStampKey(store.id);
  const face = counterName(member.name);
  const tier = (await heldTier(db, member)).tier;
  return {
    firstName: face.firstName,
    lastInitial: face.lastInitial,
    cedulaLast4: member.cedula_last4 ?? "",
    status: member.status,
    level: levelHeld(stamps, member.last_purchase_at ? member.last_purchase_at.toISOString() : undefined, now),
    cerezas: member.cerezas,
    verificationLevel: member.verification_level,
    isNew: member.last_purchase_at === null,
    // the same test `grantStamp` makes: a live stamp of this house that is still fresh
    firstTimeAtStore: !stamps.some((stamp) => stamp.stamp_key === placeKey && stamp.fresh_until > now),
    purchasesToday,
    canRedeem: memberCanRedeem(member, now),
    redemptionsFrozenUntil: redemptionsFrozen(member, now) && member.redemptions_frozen_until ? member.redemptions_frozen_until.toISOString() : null,
    activeRedemption: held ? toRedemptionView(held) : null,
    rewards: rewardViews(member, {
      now,
      flags: { ...flags, redeem: flags.redeem && flags.counter_redeem },
      hasActiveRedemption: held !== null,
      welcomeAvailable: welcome,
    }),
    welcomeAvailable: welcome,
    redeemedToday,
    debt: member.debt,
    tier,
  };
}
