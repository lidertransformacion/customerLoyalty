import type { RedemptionVoidReason, ScanInput, StaffRole } from "@/src/contract/api";
import type { RewardId } from "@/src/data/rules";
import {
  MEMBER_DAILY_REDEMPTIONS,
  REDEMPTION_HOLD_MINUTES,
  RULE_VERSION,
  WELCOME_REWARD_ID,
  isOncePerMember,
  requiredLevelForReward,
  rewardById,
  type Reward,
} from "@/src/data/rules";

import type { Db } from "../db/client";
import { withMemberLock, withSavepoint, type Queryable, type Trx } from "../db/tx";
import type { MemberRow, RedemptionRow, StoreRow } from "../db/types";
import { audit } from "../lib/audit";
import { apiError, isUniqueViolation } from "../lib/errors";
import { BUSINESS_TZ, addMinutes, businessDate, endOfBusinessDate, startOfBusinessDate } from "../lib/time";
import { postLedger, type LedgerActor } from "./ledger";
import { rewardValueNow } from "./rewards";

/**
 * Redemptions: a reward the member holds on their phone and the counter hands over.
 *
 *   held ──(counter hands it over)──▶ consumed ──(lead or admin voids)──▶ consumed + voided_at (+cost back)
 *     ├───(member cancels)──────────▶ released   (+cost back)
 *     └───(ten minutes pass)────────▶ expired    (+cost back)
 *
 *   (0002) the till reads the member's QR ──▶ consumed at once (`initiated_by = 'counter'`)
 *
 * Holding takes the cerezas out of the balance at once (a negative `redemption` ledger row), so
 * they cannot be spent twice; releasing, expiring or voiding puts them back (`redemption_release`;
 * the ledger's unique key makes a second return impossible). Whenever the cerezas leave, the
 * reward's peso value in force is copied onto the row (`value_cop`, `cost_cop`).
 *
 * Rule version 2: one delivered redemption per member per business day (`MEMBER_DAILY_REDEMPTIONS`), app and till together,
 * a voided one included (`redemptionsOn`); and no staff member hands over, redeems or voids on the
 * account that has their own cedula (`403 self_redemption_blocked`).
 *
 * Three modules meet here: `me` holds and cancels, `counter` consumes, redeems and voids, `admin`
 * lists and voids. All of them go through this file, inside `withMemberLock`, so the state machine
 * has one implementation.
 *
 * Expiry is lazy: nothing runs on a timer. Every function below first settles the member's
 * stale holds, and `settleRedemptions` does the same for reads (`GET /me/home`). Without that
 * the unique index `redemptions_one_held` would refuse the next hold for ever.
 *
 * What stays with the callers: the feature flag (the contract gates the routes) and the audit row
 * of what a person did (held, released, consumed). Expiry is nobody's action: it is audited here.
 */

/** The reward waiting at the counter right now: held and not out of time. */
export async function activeRedemption(db: Queryable, memberId: string, now: Date): Promise<RedemptionRow | null> {
  const row = await db
    .selectFrom("redemptions")
    .selectAll()
    .where("member_id", "=", memberId)
    .where("status", "=", "held")
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return row ?? null;
}

async function closeHold(trx: Trx, hold: RedemptionRow, status: "released" | "expired", actor: LedgerActor, now: Date): Promise<RedemptionRow> {
  const closed = await trx
    .updateTable("redemptions")
    .set({ status, closed_at: now })
    .where("id", "=", hold.id)
    .where("status", "=", "held")
    .returningAll()
    .executeTakeFirst();
  if (!closed) throw apiError("redemption_not_active");
  // a free reward (the welcome) took nothing, so nothing goes back: the ledger has no zero rows
  if (hold.cost === 0) return closed;
  await postLedger(trx, hold.member_id, {
    kind: "redemption_release",
    delta: hold.cost,
    sourceType: "redemption",
    sourceId: hold.id,
    redemptionId: hold.id,
    actor,
    labelArgs: { rewardId: hold.reward_id },
    at: now,
  });
  return closed;
}

/**
 * Gives back the cerezas of every hold whose time ran out. Under the member lock.
 * Returns what it expired (normally nothing, at most one row).
 */
export async function expireStaleRedemptions(trx: Trx, memberId: string, now: Date): Promise<RedemptionRow[]> {
  const stale = await trx
    .selectFrom("redemptions")
    .selectAll()
    .where("member_id", "=", memberId)
    .where("status", "=", "held")
    .where("expires_at", "<=", now)
    .execute();
  const expired: RedemptionRow[] = [];
  for (const hold of stale) {
    expired.push(await closeHold(trx, hold, "expired", { type: "system" }, now));
    await audit(trx, {
      action: "redemption.expired",
      actor: { type: "system" },
      target: { type: "redemption", id: hold.id },
      details: { memberId, rewardId: hold.reward_id, cost: hold.cost },
    });
  }
  return expired;
}

/**
 * For reads: settles stale holds if there are any, and takes the member lock only then, so the
 * usual `GET /me/home` stays a plain read. Returns true when cerezas went back.
 */
export async function settleRedemptions(db: Db, memberId: string, now: Date): Promise<boolean> {
  const stale = await db
    .selectFrom("redemptions")
    .select("id")
    .where("member_id", "=", memberId)
    .where("status", "=", "held")
    .where("expires_at", "<=", now)
    .limit(1)
    .executeTakeFirst();
  if (!stale) return false;
  const expired = await withMemberLock(db, memberId, (trx) => expireStaleRedemptions(trx, memberId, now));
  return expired.length > 0;
}

export type HeldRedemption = { redemption: RedemptionRow; replayed: boolean };

/**
 * Holds a reward: the member side of a redemption. Inside `withMemberLock`, with the row the lock
 * returned. Refuses, in this order:
 *   `400 validation_failed`        an unknown reward
 *   `403 account_suspended`
 *   `403 verification_required`    below the level the reward asks for (`details.requiredLevel`)
 *   `403 redemptions_frozen`       inside the 24 hours after a counter reset (`details.until`)
 *   `409 redemption_already_active`
 *   `409 reward_already_claimed`   a once-per-member reward (the welcome) already delivered (schema 12)
 *   `429 redemption_daily_limit`   the day's allowance delivered in Bogotá (`retryAfter` to local midnight)
 *   `409 insufficient_cerezas`     (`details.missing`)
 * The same Idempotency-Key again returns the first hold (`replayed: true`) and takes nothing;
 * the same key for another member or reward is `409 idempotency_key_reused`.
 */
export async function holdRedemption(
  trx: Trx,
  member: MemberRow,
  input: { rewardId: RewardId | string; idempotencyKey: string; now: Date },
): Promise<HeldRedemption> {
  const { now } = input;
  const reward = rewardById(input.rewardId);
  if (!reward) throw apiError("validation_failed", { fields: { rewardId: "invalid" } });

  const replay = await trx.selectFrom("redemptions").selectAll().where("idempotency_key", "=", input.idempotencyKey).executeTakeFirst();
  if (replay) {
    if (replay.member_id !== member.id || replay.reward_id !== reward.id) throw apiError("idempotency_key_reused");
    return { redemption: replay, replayed: true };
  }

  if (member.status !== "active") throw apiError("account_suspended");
  const requiredLevel = requiredLevelForReward(reward);
  if (member.verification_level < requiredLevel) {
    throw apiError("verification_required", { details: { requiredLevel, currentLevel: member.verification_level } });
  }
  if (member.redemptions_frozen_until && member.redemptions_frozen_until > now) {
    throw apiError("redemptions_frozen", { details: { until: member.redemptions_frozen_until.toISOString() } });
  }

  await expireStaleRedemptions(trx, member.id, now);
  if (await activeRedemption(trx, member.id, now)) throw apiError("redemption_already_active");
  await assertNotClaimed(trx, member.id, reward);
  // the member is at no store: the day is Bogotá's, like every business date of the pilot
  await assertDailyRedemptionsLeft(trx, member.id, BUSINESS_TZ, now);

  const value = await rewardValueNow(trx, reward.id);
  let redemption: RedemptionRow;
  try {
    redemption = await withSavepoint(trx, () =>
      trx
        .insertInto("redemptions")
        .values({
          member_id: member.id,
          reward_id: reward.id,
          cost: reward.points,
          idempotency_key: input.idempotencyKey,
          created_at: now,
          expires_at: addMinutes(now, REDEMPTION_HOLD_MINUTES),
          rule_version: RULE_VERSION,
          value_cop: value.valueCop,
          cost_cop: value.costCop,
        })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  } catch (error) {
    if (isUniqueViolation(error, "redemptions_one_held")) throw apiError("redemption_already_active");
    if (isUniqueViolation(error, "redemptions_once_per_member")) throw apiError("reward_already_claimed");
    throw error;
  }
  // the balance is checked here: too few cerezas throws and the whole transaction, hold included, is undone.
  // A free reward (the welcome) moves no cerezas and writes no ledger row.
  if (reward.points > 0) await postLedger(trx, member.id, {
    kind: "redemption",
    delta: -reward.points,
    sourceType: "redemption",
    sourceId: redemption.id,
    redemptionId: redemption.id,
    actor: { type: "member", id: member.id },
    labelArgs: { rewardId: reward.id },
    at: now,
  });
  return { redemption, replayed: false };
}

async function ownHold(trx: Trx, memberId: string, redemptionId: string, now: Date): Promise<RedemptionRow> {
  await expireStaleRedemptions(trx, memberId, now);
  const hold = await trx.selectFrom("redemptions").selectAll().where("id", "=", redemptionId).where("member_id", "=", memberId).executeTakeFirst();
  // somebody else's redemption is not found, exactly like one that never existed
  if (!hold) throw apiError("not_found");
  if (hold.status !== "held") throw apiError("redemption_not_active");
  return hold;
}

/** The member changes their mind: the cerezas go back. `404` for a redemption that is not theirs, `409 redemption_not_active` otherwise. */
export async function releaseRedemption(trx: Trx, memberId: string, redemptionId: string, now: Date): Promise<RedemptionRow> {
  const hold = await ownHold(trx, memberId, redemptionId, now);
  return closeHold(trx, hold, "released", { type: "member", id: memberId }, now);
}

/**
 * The counter hands the reward over. No ledger row: the cerezas left the balance when it was held.
 * `staffCedulaHmac` (the keyed hash of the staff member's own cedula, when on file): handing over
 * one's own reward is `403 self_redemption_blocked`. The daily cap was checked when it was held.
 */
export async function consumeRedemption(
  trx: Trx,
  memberId: string,
  redemptionId: string,
  by: { staffId: string; storeId: string; now: Date; staffCedulaHmac?: Buffer | null },
): Promise<RedemptionRow> {
  if (by.staffCedulaHmac) {
    const owner = await trx.selectFrom("members").select("cedula_hmac").where("id", "=", memberId).executeTakeFirst();
    if (owner && sameCedula(by.staffCedulaHmac, owner.cedula_hmac)) throw apiError("self_redemption_blocked");
  }
  const hold = await ownHold(trx, memberId, redemptionId, by.now);
  const reward = rewardById(hold.reward_id);
  if (reward) await assertNotClaimed(trx, memberId, reward);
  let consumed: RedemptionRow | undefined;
  try {
    consumed = await trx
      .updateTable("redemptions")
      .set({ status: "consumed", consumed_at: by.now, consumed_by: by.staffId, consumed_store_id: by.storeId })
      .where("id", "=", hold.id)
      .where("status", "=", "held")
      .returningAll()
      .executeTakeFirst();
  } catch (error) {
    if (isUniqueViolation(error, "redemptions_once_per_member")) throw apiError("reward_already_claimed");
    throw error;
  }
  if (!consumed) throw apiError("redemption_not_active");
  return consumed;
}

/**
 * Puts every held reward of the member back into the balance, whoever asks and whatever the
 * clock says. For a purchase reversal: cerezas parked in a hold are outside the balance, and a
 * reversal that could not see them would be dodged by holding first and cancelling afterwards.
 */
export async function releaseAllHolds(trx: Trx, memberId: string, actor: LedgerActor, now: Date): Promise<RedemptionRow[]> {
  await expireStaleRedemptions(trx, memberId, now);
  const holds = await trx.selectFrom("redemptions").selectAll().where("member_id", "=", memberId).where("status", "=", "held").execute();
  const released: RedemptionRow[] = [];
  for (const hold of holds) released.push(await closeHold(trx, hold, "released", actor, now));
  return released;
}

/* ------------------------------------------------------------------ */
/* 0002: the daily cap, the redemption at the till, the void           */
/* ------------------------------------------------------------------ */

function sameCedula(staffCedulaHmac: Buffer | null | undefined, memberCedulaHmac: Buffer): boolean {
  return !!staffCedulaHmac && staffCedulaHmac.length === memberCedulaHmac.length && staffCedulaHmac.equals(memberCedulaHmac);
}

/**
 * Schema 12: whether the member already received a once-per-member reward (the welcome): a
 * delivered row of it that was not voided. A hold of it waiting does not count (it can still be
 * released or run out); the unique index `redemptions_once_per_member` backs this up.
 */
export async function rewardClaimed(db: Queryable, memberId: string, rewardId: string): Promise<boolean> {
  const row = await db
    .selectFrom("redemptions")
    .select("id")
    .where("member_id", "=", memberId)
    .where("reward_id", "=", rewardId as RewardId)
    .where("status", "=", "consumed")
    .where("voided_at", "is", null)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** Schema 12: true while the member has not received the welcome experience (`MemberView.welcomeAvailable`). */
export async function welcomeAvailable(db: Queryable, memberId: string): Promise<boolean> {
  return !(await rewardClaimed(db, memberId, WELCOME_REWARD_ID));
}

/** `409 reward_already_claimed` for a once-per-member reward the member already received. */
async function assertNotClaimed(db: Queryable, memberId: string, reward: Reward): Promise<void> {
  if (isOncePerMember(reward) && (await rewardClaimed(db, memberId, reward.id))) throw apiError("reward_already_claimed");
}

/**
 * Redemptions delivered to the member on that business date (in `timeZone`), app and till
 * together. Voided ones count: a void gives the cerezas back, not the day's allowance.
 */
export async function redemptionsOn(db: Queryable, memberId: string, date: string, timeZone: string): Promise<number> {
  const row = await db
    .selectFrom("redemptions")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("member_id", "=", memberId)
    .where("status", "=", "consumed")
    .where("consumed_at", ">=", startOfBusinessDate(date, timeZone))
    .where("consumed_at", "<", endOfBusinessDate(date, timeZone))
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

/** `429 redemption_daily_limit`, with `retryAfter` to local midnight, once `MEMBER_DAILY_REDEMPTIONS` were delivered today. */
async function assertDailyRedemptionsLeft(db: Queryable, memberId: string, timeZone: string, now: Date): Promise<void> {
  const today = businessDate(now, timeZone);
  if ((await redemptionsOn(db, memberId, today, timeZone)) >= MEMBER_DAILY_REDEMPTIONS) {
    const seconds = (endOfBusinessDate(today, timeZone).getTime() - now.getTime()) / 1000;
    throw apiError("redemption_daily_limit", { retryAfter: Math.max(1, seconds) });
  }
}

/** The redemption a request with this `Idempotency-Key` already made, if any (any member, any state). */
export async function findRedemptionByIdempotencyKey(db: Queryable, key: string): Promise<RedemptionRow | null> {
  const row = await db.selectFrom("redemptions").selectAll().where("idempotency_key", "=", key).executeTakeFirst();
  return row ?? null;
}

export type CounterRedemptionInput = {
  rewardId: RewardId | string;
  idempotencyKey: string;
  /** From the presenceRef: the proof of the code read, and how it reached the page. */
  presence: { proof: Buffer; input: ScanInput };
  staff: { id: string; cedulaHmac: Buffer | null };
  store: Pick<StoreRow, "id" | "timezone">;
  now: Date;
};

/**
 * A redemption started and delivered at the till, proved by the member's QR read for it. Inside
 * `withMemberLock`, with the row the lock returned. The caller has already read the presenceRef,
 * replayed an earlier answer for the same key, and refused an expired presence. Refuses, in order:
 *   `403 account_suspended`
 *   `403 self_redemption_blocked`  the cashier's own cedula
 *   `400 validation_failed`        an unknown reward (`fields.rewardId`)
 *   `403 verification_required`    (`details.requiredLevel`, `details.currentLevel`)
 *   `403 redemptions_frozen`       (`details.until`)
 *   `409 redemption_already_active` a hold from the app is waiting: hand that one over
 *   `409 reward_already_claimed`   a once-per-member reward (the welcome) already delivered (schema 12)
 *   `429 redemption_daily_limit`   (`retryAfter` to local midnight, store time zone)
 *   `409 presence_used`            that code already paid for a redemption
 *   `409 idempotency_key_reused`   the key belongs to another member's redemption
 *   `409 insufficient_cerezas`     (`details.missing`)
 * The row is born `consumed`, `initiated_by = 'counter'`, with the proof, the input and the peso
 * value in force. `expires_at` is `created_at + REDEMPTION_HOLD_MINUTES` only to satisfy the 0001
 * check; it means nothing for such a row. The audit row is the caller's.
 */
export async function redeemAtCounter(trx: Trx, member: MemberRow, input: CounterRedemptionInput): Promise<RedemptionRow> {
  const { now, staff, store } = input;
  if (member.status !== "active") throw apiError("account_suspended");
  if (sameCedula(staff.cedulaHmac, member.cedula_hmac)) throw apiError("self_redemption_blocked");
  const reward = rewardById(input.rewardId);
  if (!reward) throw apiError("validation_failed", { fields: { rewardId: "invalid" } });
  const requiredLevel = requiredLevelForReward(reward);
  if (member.verification_level < requiredLevel) {
    throw apiError("verification_required", { details: { requiredLevel, currentLevel: member.verification_level } });
  }
  if (member.redemptions_frozen_until && member.redemptions_frozen_until > now) {
    throw apiError("redemptions_frozen", { details: { until: member.redemptions_frozen_until.toISOString() } });
  }
  await expireStaleRedemptions(trx, member.id, now);
  if (await activeRedemption(trx, member.id, now)) throw apiError("redemption_already_active");
  await assertNotClaimed(trx, member.id, reward);
  await assertDailyRedemptionsLeft(trx, member.id, store.timezone, now);

  const value = await rewardValueNow(trx, reward.id);
  let redemption: RedemptionRow;
  try {
    redemption = await withSavepoint(trx, () =>
      trx
        .insertInto("redemptions")
        .values({
          member_id: member.id,
          reward_id: reward.id,
          cost: reward.points,
          status: "consumed",
          idempotency_key: input.idempotencyKey,
          created_at: now,
          expires_at: addMinutes(now, REDEMPTION_HOLD_MINUTES),
          consumed_at: now,
          consumed_by: staff.id,
          consumed_store_id: store.id,
          rule_version: RULE_VERSION,
          initiated_by: "counter",
          presence_proof: input.presence.proof,
          presence_input: input.presence.input,
          value_cop: value.valueCop,
          cost_cop: value.costCop,
        })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  } catch (error) {
    if (isUniqueViolation(error, "redemptions_presence_uq")) throw apiError("presence_used");
    if (isUniqueViolation(error, "redemptions_idempotency_key_key")) throw apiError("idempotency_key_reused");
    if (isUniqueViolation(error, "redemptions_once_per_member")) throw apiError("reward_already_claimed");
    throw error;
  }
  // the balance is checked here: too few cerezas throws and the whole transaction, row included, is undone.
  // A free reward (the welcome) moves no cerezas and writes no ledger row.
  if (reward.points > 0) await postLedger(trx, member.id, {
    kind: "redemption",
    delta: -reward.points,
    sourceType: "redemption",
    sourceId: redemption.id,
    redemptionId: redemption.id,
    storeId: store.id,
    actor: { type: "staff", id: staff.id },
    labelArgs: { rewardId: reward.id },
    at: now,
  });
  return redemption;
}

export type VoidCaller = {
  id: string;
  role: StaffRole;
  /** The store the session works at; null for the admin panel. */
  storeId: string | null;
};

/**
 * Whether this caller may void this redemption now, and until when.
 *
 * - Only a delivered (`consumed`) redemption that was not voided yet.
 * - The admin panel (`role: "admin"`, `storeId: null`): any time, any store. `until` is null.
 * - At the counter (a lead or an admin with a store): the store of the hand-over, the same business
 *   day in `timeZone` (the store's), and never one's own hand-over. `until` is the local midnight.
 * - A cashier, or any other role: never.
 *
 * It does not count the lead's five voids a day nor look at cedulas: the handler does both.
 */
export function voidWindow(redemption: RedemptionRow, caller: VoidCaller, timeZone: string, now: Date): { allowed: boolean; until: Date | null } {
  const no = { allowed: false, until: null };
  if (redemption.status !== "consumed" || redemption.voided_at !== null || !redemption.consumed_at) return no;
  if (caller.role === "admin" && caller.storeId === null) return { allowed: true, until: null };
  if (caller.role !== "store_lead" && caller.role !== "admin") return no;
  if (caller.storeId === null || redemption.consumed_store_id !== caller.storeId) return no;
  if (redemption.consumed_by === caller.id) return no;
  const day = businessDate(redemption.consumed_at, timeZone);
  if (businessDate(now, timeZone) !== day) return no;
  return { allowed: true, until: endOfBusinessDate(day, timeZone) };
}

/**
 * Voids a delivered redemption: the cerezas go back (`redemption_release`, `+cost`, at the store
 * of the hand-over), the row says who, when and why. Inside `withMemberLock` for that member.
 * Who may do it, when, and the cedula check are the caller's (`voidWindow`). Refuses:
 *   `404 not_found`         not this member's, or never delivered
 *   `409 already_voided`
 *   `422 reason_required`   `other` without a note
 * The day's allowance does not come back: `redemptionsOn` still counts it. The audit row is the caller's.
 */
export async function voidRedemption(
  trx: Trx,
  member: MemberRow,
  redemption: RedemptionRow,
  by: { staffId: string; reason: RedemptionVoidReason; note: string | null; now: Date },
): Promise<RedemptionRow> {
  if (redemption.member_id !== member.id || redemption.status !== "consumed") throw apiError("not_found");
  const note = by.note?.trim() ? by.note.trim() : null;
  if (by.reason === "other" && !note) throw apiError("reason_required");
  const voided = await trx
    .updateTable("redemptions")
    .set({ voided_at: by.now, voided_by: by.staffId, void_reason: by.reason, void_note: note })
    .where("id", "=", redemption.id)
    .where("status", "=", "consumed")
    .where("voided_at", "is", null)
    .returningAll()
    .executeTakeFirst();
  if (!voided) throw apiError("already_voided");
  // a free reward (the welcome) gave no cerezas away: the void only opens it again
  if (voided.cost === 0) return voided;
  await postLedger(trx, member.id, {
    kind: "redemption_release",
    delta: voided.cost,
    sourceType: "redemption",
    sourceId: voided.id,
    redemptionId: voided.id,
    storeId: voided.consumed_store_id,
    actor: { type: "staff", id: by.staffId },
    labelArgs: { rewardId: voided.reward_id },
    at: by.now,
  });
  return voided;
}
