import type { CounterRedemptionEntry, CounterRedeemResponse, StaffRole, VoidBlockedReason } from "@/src/contract/api";
import { LEAD_VOIDS_PER_DAY, type RewardId } from "@/src/data/rules";

import { lockMember, withMemberLock, type Queryable } from "../../db/tx";
import type { RedemptionRow, StoreRow } from "../../db/types";
import { assertStoreOpen } from "../../domain/purchases";
import { findRedemptionByIdempotencyKey, redeemAtCounter, voidRedemption, voidWindow } from "../../domain/redemptions";
import { staffRefs } from "../../domain/staff";
import { counterName, toRedemptionView } from "../../domain/views";
import { requestOrigin, type AuthedStaff } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit, looksLikeCedula } from "../../lib/audit";
import { apiError, invalidField } from "../../lib/errors";
import { businessDate, endOfBusinessDate, startOfBusinessDate } from "../../lib/time";
import { withStaffTurn } from "./members";
import { counterMemberView, memberNow, storeOf } from "./view";

/**
 * A redemption started and delivered at the till, and its void.
 *
 * `POST /counter/redemptions` spends a `presenceRef`: minted only when the member's live QR was
 * read at this till, by this cashier, with `purpose: "redeem"` (`members.ts`), three minutes, one
 * code for one reward (the unique index on the proof). The rules are `redeemAtCounter`'s; this
 * file adds, in this order: the `redeem` switch, the reference, the member lock, the replay of the
 * same `Idempotency-Key` (BEFORE the clock: a retry after the three minutes still gets its first
 * answer), the expiry, and the audit line in the same transaction.
 *
 * `POST /counter/redemptions/:id/void` (lead or admin at their store) gives the cerezas back. The
 * day's allowance does not come back: a voided redemption still counts (`redemptionsOn`).
 */

function sameHash(a: Buffer | null | undefined, b: Buffer | null | undefined): boolean {
  return !!a && !!b && a.length === b.length && a.equals(b);
}

/** Who acts, as `voidWindow` asks for it: at the counter the store is always the session's. */
function voidCaller(staff: Pick<AuthedStaff, "id" | "role">, storeId: string): { id: string; role: StaffRole; storeId: string } {
  return { id: staff.id, role: staff.role, storeId };
}

/** Voids this staff member made in the store's business day of `now`. */
async function voidsToday(db: Queryable, staffId: string, timeZone: string, now: Date): Promise<number> {
  const day = businessDate(now, timeZone);
  const row = await db
    .selectFrom("redemptions")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("voided_by", "=", staffId)
    .where("voided_at", ">=", startOfBusinessDate(day, timeZone))
    .where("voided_at", "<", endOfBusinessDate(day, timeZone))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Whether the caller may void this redemption now, until when, and if not, why: `voidWindow`
 * (delivered, not voided, this store, the same business day, not their own hand-over, a lead or an
 * admin), and besides it the two things the window leaves to the caller: never on the account with
 * one's own cedula, and a lead with `LEAD_VOIDS_PER_DAY` voids today has none left. The reason
 * (`VoidBlockedReason`, 0003) is the most lasting one, so the page can say who can still do it.
 */
function voidableFor(
  redemption: RedemptionRow,
  memberCedulaHmac: Buffer | null,
  caller: { staff: Pick<AuthedStaff, "id" | "role" | "cedulaHmac">; storeId: string; leadVoidsLeft: boolean },
  timeZone: string,
  now: Date,
): { voidable: boolean; voidableUntil: string | null; voidBlockedReason: VoidBlockedReason | null } {
  const window = voidWindow(redemption, voidCaller(caller.staff, caller.storeId), timeZone, now);
  const reason = voidBlockedReason(redemption, memberCedulaHmac, caller, timeZone, now);
  const allowed = window.allowed && reason === null;
  return {
    voidable: allowed,
    voidableUntil: allowed && window.until ? window.until.toISOString() : null,
    voidBlockedReason: allowed ? null : (reason ?? "window_closed"),
  };
}

function voidBlockedReason(
  redemption: RedemptionRow,
  memberCedulaHmac: Buffer | null,
  caller: { staff: Pick<AuthedStaff, "id" | "role" | "cedulaHmac">; storeId: string; leadVoidsLeft: boolean },
  timeZone: string,
  now: Date,
): VoidBlockedReason | null {
  if (redemption.voided_at !== null) return "already_voided";
  if (caller.staff.role !== "store_lead" && caller.staff.role !== "admin") return "role";
  if (redemption.status !== "consumed" || !redemption.consumed_at || redemption.consumed_store_id !== caller.storeId) return "window_closed";
  if (businessDate(redemption.consumed_at, timeZone) !== businessDate(now, timeZone)) return "window_closed";
  if (redemption.consumed_by === caller.staff.id) return "own_handover";
  if (sameHash(caller.staff.cedulaHmac, memberCedulaHmac)) return "own_account";
  if (caller.staff.role === "store_lead" && !caller.leadVoidsLeft) return "lead_daily_limit";
  return null;
}

/** `POST /counter/redemptions` */
export const redeemAtTill: Handler<"counter.redeem"> = async ({ staff, storeId, body, idempotencyKey, ctx, now, request }) => {
  // the route's own switch is `counter_redeem` (the door); redemptions as a whole are `redeem`
  await ctx.flags.assertOn("redeem");
  // `400 presence_invalid`: not ours, altered, or minted for another cashier or store
  const presence = ctx.tokens.readPresenceRef(body.presenceRef, { staffId: staff.id, storeId });
  const store = await storeOf(ctx.db, storeId);
  const flags = await ctx.flags.all();

  return withMemberLock(ctx.db, presence.memberId, async (trx, member): Promise<CounterRedeemResponse> => {
    const answer = async (redemption: RedemptionRow): Promise<CounterRedeemResponse> => {
      const leadVoidsLeft = staff.role !== "store_lead" || (await voidsToday(trx, staff.id, store.timezone, now)) < LEAD_VOIDS_PER_DAY;
      return {
        redemption: toRedemptionView(redemption),
        member: await counterMemberView(trx, await memberNow(trx, member.id), store, now, flags),
        ...voidableFor(redemption, member.cedula_hmac, { staff, storeId, leadVoidsLeft }, store.timezone, now),
      };
    };

    // a retry of the same sheet: the first answer, even after the three minutes
    const first = await findRedemptionByIdempotencyKey(trx, idempotencyKey);
    if (first) {
      const same =
        first.member_id === member.id &&
        first.reward_id === body.rewardId &&
        first.initiated_by === "counter" &&
        first.consumed_by === staff.id &&
        first.consumed_store_id === store.id;
      if (!same) throw apiError("idempotency_key_reused");
      return answer(first);
    }

    if (presence.expiresAt.getTime() <= now.getTime()) throw apiError("presence_expired");
    // `403 store_not_pilot`: no reward leaves a store that is not in the pilot (0003)
    assertStoreOpen(store);

    // suspended, own cedula, unknown reward, verification, frozen, a hold waiting, the day's cap,
    // the code already used, the balance: in that order
    const redemption = await redeemAtCounter(trx, member, {
      rewardId: body.rewardId,
      idempotencyKey,
      presence: { proof: presence.proof, input: presence.input },
      staff: { id: staff.id, cedulaHmac: staff.cedulaHmac },
      store,
      now,
    });
    await audit(trx, {
      action: "redemption.counter_redeemed",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "redemption", id: redemption.id },
      storeId: store.id,
      ...requestOrigin(request),
      details: {
        memberId: member.id,
        rewardId: redemption.reward_id,
        cost: redemption.cost,
        valueCop: redemption.value_cop,
        via: presence.via,
        input: presence.input,
      },
    });
    return answer(redemption);
  });
};

/**
 * `POST /counter/redemptions/:id/void` (lead or admin, at their store). Refuses, in this order:
 *   `400 validation_failed`        a note that looks like a cedula (`fields.note`)
 *   `404 not_found`                no such delivered redemption at THIS store
 *   `409 already_voided`
 *   `403 void_window_closed`       not the business day of the hand-over (later: the admin, in the panel)
 *   `403 forbidden`                one's own hand-over
 *   `403 self_redemption_blocked`  the account with one's own cedula
 *   `429 rate_limited`             a lead's `LEAD_VOIDS_PER_DAY` are used (`retryAfter` to local midnight); an admin has no cap
 *   `422 reason_required`          `other` without a note
 * Lock order of the house: the staff member's turn, then the member.
 */
export const voidAtTill: Handler<"counter.voidRedemption"> = async ({ staff, storeId, params, body, ctx, now, request }) => {
  const note = body.note?.trim() ? body.note.trim() : null;
  // the note is kept on the redemption: a number that looks like a cedula does not go there
  if (note && looksLikeCedula(note)) throw invalidField("note");

  const found = await ctx.db.selectFrom("redemptions").selectAll().where("id", "=", params.id).executeTakeFirst();
  // another store's, one never delivered, one that does not exist: the same answer
  if (!found || found.status !== "consumed" || !found.consumed_at || found.consumed_store_id !== storeId) throw apiError("not_found");
  if (found.voided_at) throw apiError("already_voided");
  const store = await storeOf(ctx.db, storeId);
  if (businessDate(found.consumed_at, store.timezone) !== businessDate(now, store.timezone)) throw apiError("void_window_closed");
  if (found.consumed_by === staff.id) throw apiError("forbidden", { message: "A redemption you handed over is voided by another lead or the admin." });
  const flags = await ctx.flags.all();

  return withStaffTurn(ctx.db, staff.id, async (trx) => {
    const member = await lockMember(trx, found.member_id);
    if (sameHash(staff.cedulaHmac, member.cedula_hmac)) throw apiError("self_redemption_blocked");
    if (staff.role === "store_lead" && (await voidsToday(trx, staff.id, store.timezone, now)) >= LEAD_VOIDS_PER_DAY) {
      const seconds = (endOfBusinessDate(businessDate(now, store.timezone), store.timezone).getTime() - now.getTime()) / 1000;
      throw apiError("rate_limited", { retryAfter: Math.max(1, Math.ceil(seconds)) });
    }
    // the row again, under the lock: a void that won the race is `409 already_voided` here
    const current = await trx.selectFrom("redemptions").selectAll().where("id", "=", found.id).executeTakeFirstOrThrow();
    if (current.voided_at) throw apiError("already_voided");
    const voided = await voidRedemption(trx, member, current, { staffId: staff.id, reason: body.reason, note, now });
    await audit(trx, {
      action: "redemption.voided",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "redemption", id: voided.id },
      storeId: store.id,
      ...requestOrigin(request),
      details: { memberId: member.id, rewardId: voided.reward_id, cost: voided.cost, reason: body.reason, hasNote: note !== null, initiatedBy: voided.initiated_by },
    });
    return { redemption: toRedemptionView(voided), member: await counterMemberView(trx, await memberNow(trx, member.id), store, now, flags) };
  });
};

/** A store's day of redemptions is a few dozen; the bound only keeps a mistake from reading the table. */
const TODAY_LIMIT = 1000;

/**
 * The redemptions delivered at this store on the business day of `now`, newest first: this staff
 * member's hand-overs (`mine`) or the whole store's, with whether the caller may void each one,
 * and the two totals (delivered and not voided).
 */
export async function redemptionsToday(
  db: Queryable,
  caller: { staff: Pick<AuthedStaff, "id" | "role" | "cedulaHmac">; scope: "mine" | "store" },
  store: Pick<StoreRow, "id" | "timezone">,
  now: Date,
): Promise<{ entries: CounterRedemptionEntry[]; delivered: number; cerezas: number }> {
  const day = businessDate(now, store.timezone);
  let query = db
    .selectFrom("redemptions")
    .innerJoin("members", "members.id", "redemptions.member_id")
    .selectAll("redemptions")
    .select(["members.name as member_name", "members.cedula_last4 as member_cedula_last4", "members.cedula_hmac as member_cedula_hmac"])
    .where("redemptions.status", "=", "consumed")
    .where("redemptions.consumed_store_id", "=", store.id)
    .where("redemptions.consumed_at", ">=", startOfBusinessDate(day, store.timezone))
    .where("redemptions.consumed_at", "<", endOfBusinessDate(day, store.timezone));
  if (caller.scope === "mine") query = query.where("redemptions.consumed_by", "=", caller.staff.id);
  const rows = await query.orderBy("redemptions.consumed_at", "desc").orderBy("redemptions.id", "desc").limit(TODAY_LIMIT).execute();

  const refs = await staffRefs(db, rows.map((row) => row.consumed_by));
  const leadVoidsLeft = caller.staff.role !== "store_lead" || (await voidsToday(db, caller.staff.id, store.timezone, now)) < LEAD_VOIDS_PER_DAY;
  const entries = rows.map((row): CounterRedemptionEntry => {
    const face = counterName(row.member_name);
    return {
      id: row.id,
      rewardId: row.reward_id as RewardId,
      cost: row.cost,
      at: (row.consumed_at ?? row.created_at).toISOString(),
      initiatedBy: row.initiated_by,
      staff: (row.consumed_by ? refs.get(row.consumed_by) : undefined) ?? { id: row.consumed_by ?? "", name: "" },
      memberFirstName: face.firstName,
      memberLastInitial: face.lastInitial,
      memberCedulaLast4: row.member_cedula_last4 ?? "",
      voidedAt: row.voided_at ? row.voided_at.toISOString() : null,
      ...voidableFor(row, row.member_cedula_hmac, { staff: caller.staff, storeId: store.id, leadVoidsLeft }, store.timezone, now),
    };
  });
  const standing = rows.filter((row) => row.voided_at === null);
  return { entries, delivered: standing.length, cerezas: standing.reduce((sum, row) => sum + row.cost, 0) };
}
