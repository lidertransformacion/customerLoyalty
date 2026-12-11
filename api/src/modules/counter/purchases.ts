import type { EarnedBreakdown, RegisterPurchaseResponse } from "@/src/contract/api";
import type { Flags } from "@/src/contract/flags";
import { levelFor, ticketPoints } from "@/src/data/rules";

import { withMemberLock, type Trx } from "../../db/tx";
import type { MemberRow, PurchaseRow, StampRow, StoreRow } from "../../db/types";
import {
  assertPurchaseAllowed,
  findPurchaseByIdempotencyKey,
  postPurchase,
  reversePurchase,
  toPurchaseViews,
  type ReversalCaller,
} from "../../domain/purchases";
import { expireStaleRedemptions } from "../../domain/redemptions";
import { liveStamps } from "../../domain/stamps";
import { toStampView } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit, looksLikeCedula } from "../../lib/audit";
import type { PushNotice } from "../../push";
import { apiError, invalidField } from "../../lib/errors";
import { assertReceiptIsNotCedula, receiptRaw, requireReceipt } from "../../lib/receipt";
import { businessDate } from "../../lib/time";
import { redemptionsToday } from "./redeem";
import { callerOf, counterMemberView, memberNow, storeOf } from "./view";

/**
 * Purchases at the counter: register a receipt, undo one, and the list of today.
 *
 * The cashier sends who (the `memberRef`), which receipt and how much. Everything else is the
 * server's: the business date, the cerezas, the stamp, the level. Nothing is written about a
 * member outside `withMemberLock`, and the audit row goes in the transaction that did the thing.
 */

type Answer = {
  purchase: PurchaseRow;
  earned: EarnedBreakdown;
  stamps: StampRow[];
  level: RegisterPurchaseResponse["level"];
  tier: NonNullable<RegisterPurchaseResponse["tier"]>;
};

/**
 * What the first request answered, rebuilt from what it wrote: the same purchase, the same
 * breakdown, the stamps it left. `level.before` is the level without those stamps.
 */
async function replayed(trx: Trx, purchase: PurchaseRow): Promise<Answer> {
  const points = ticketPoints({ amountCop: purchase.amount_cop, grainAmountCop: purchase.grain_amount_cop });
  const stamps = await trx.selectFrom("stamps").selectAll().where("purchase_id", "=", purchase.id).orderBy("earned_at").execute();
  const live = await liveStamps(trx, purchase.member_id);
  const own = new Set(stamps.map((stamp) => stamp.id));
  const repaid = await trx
    .selectFrom("cereza_ledger")
    .select((eb) => eb.fn.sum<string>("delta").as("total"))
    .where("purchase_id", "=", purchase.id)
    .where("kind", "=", "debt_repayment")
    .executeTakeFirstOrThrow();
  return {
    purchase,
    earned: {
      base: points.base,
      grainBonus: points.grainBonus,
      // nothing is paid with the balance at the counter yet
      prepaidBonus: purchase.cerezas_earned - points.base - points.grainBonus,
      stampBonus: purchase.stamp_bonus,
      total: purchase.cerezas_earned + purchase.stamp_bonus + purchase.tier_bonus,
      debtPaid: -Number(repaid.total ?? 0),
      ...(purchase.tier_bonus > 0 ? { tierBonus: purchase.tier_bonus } : {}),
    },
    stamps,
    level: { before: levelFor(live.filter((stamp) => !own.has(stamp.id))), after: levelFor(live) },
    tier: await replayedTier(trx, purchase),
  };
}

/** The card before and after the first request: what its evaluation wrote, or the card it was paid at. */
async function replayedTier(trx: Trx, purchase: PurchaseRow): Promise<Answer["tier"]> {
  const before = purchase.tier ?? "cafe";
  const up = await trx
    .selectFrom("tier_history")
    .select("to_tier")
    .where("purchase_id", "=", purchase.id)
    .where("kind", "=", "up")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  return { before, after: up?.to_tier ?? before };
}

async function answer(
  trx: Trx,
  result: Answer,
  member: MemberRow,
  store: StoreRow,
  caller: ReversalCaller,
  now: Date,
  flags: Flags,
): Promise<RegisterPurchaseResponse> {
  const [purchase] = await toPurchaseViews(trx, [result.purchase], caller, now);
  if (!purchase) throw new Error("registerPurchase: the purchase has no view");
  return {
    purchase,
    earned: result.earned,
    stamps: result.stamps.map(toStampView),
    level: result.level,
    member: await counterMemberView(trx, member, store, now, flags),
    tier: result.tier,
  };
}

/** `POST /counter/purchases` */
export const registerPurchase: Handler<"counter.registerPurchase"> = async ({ staff, storeId, body, idempotencyKey, ctx, now, request }) => {
  // who: only somebody this cashier resolved at this store in the last ten minutes
  const ref = ctx.tokens.verifyMemberRef(body.memberRef, { staffId: staff.id, storeId }, now);
  // what: the whole Odoo order reference, in its one spelling (`422 receipt_format_invalid`)
  const receipt = requireReceipt(body.receiptRef);
  const receiptRef = receipt.reference;
  const grainAmountCop = body.grainAmountCop ?? 0;
  const store = await storeOf(ctx.db, storeId);
  const caller = callerOf(staff, storeId);
  const flags = await ctx.flags.all();

  // schema 15: what the member is told by push, once this transaction has committed (a retry tells nothing)
  const outbox: PushNotice[] = [];
  const result = await withMemberLock(ctx.db, ref.memberId, async (trx, member) => {
    // A retry of the same form: the first answer again, and nothing moves. Looked up under the
    // lock, so a retry that overtakes its first attempt waits for it instead of racing it.
    const first = await findPurchaseByIdempotencyKey(trx, idempotencyKey);
    if (first) {
      const same =
        first.member_id === member.id &&
        first.staff_id === staff.id &&
        first.store_id === store.id &&
        first.receipt_ref === receiptRef &&
        first.amount_cop === body.amountCop &&
        first.grain_amount_cop === grainAmountCop;
      if (!same) throw apiError("idempotency_key_reused");
      return answer(trx, await replayed(trx, first), member, store, caller, now, flags);
    }

    // the member's own cedula typed in the receipt box: refused before anything keeps it
    assertReceiptIsNotCedula(ctx.env.cedulaHmacKey, receipt, member);
    // beans earn double: only while the owner has switched it on (30-Nov review, S7)
    if (grainAmountCop !== 0 && !flags.grain_at_counter) {
      throw apiError("grain_exceeds_total", { fields: { grainAmountCop: "unavailable" }, details: { flag: "grain_at_counter" } });
    }

    // pilot store, suspended account, the cashier's own cedula, the amount, three a day
    await assertPurchaseAllowed(trx, member, {
      store,
      staff: { id: staff.id, cedulaHmac: staff.cedulaHmac },
      amountCop: body.amountCop,
      grainAmountCop,
      now,
    });
    // cerezas of a hold that ran out go back first, so the balance the cashier reads is whole
    await expireStaleRedemptions(trx, member.id, now);
    // `409 receipt_already_registered`: the unique index decides between two tills
    const posted = await postPurchase(trx, member, {
      store,
      staff: { id: staff.id, cedulaHmac: staff.cedulaHmac },
      receiptRaw: receiptRaw(body.receiptRef),
      receiptRef,
      amountCop: body.amountCop,
      grainAmountCop,
      identifiedBy: ref.identifiedBy,
      idempotencyKey,
      now,
    });
    await audit(trx, {
      action: "purchase.registered",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "purchase", id: posted.purchase.id },
      storeId: store.id,
      ...requestOrigin(request),
      details: {
        memberId: member.id,
        receiptRef,
        amountCop: posted.purchase.amount_cop,
        grainAmountCop: posted.purchase.grain_amount_cop,
        cerezas: posted.earned.total,
        stampBonus: posted.earned.stampBonus,
        debtPaid: posted.earned.debtPaid ?? 0,
        stampsEarned: posted.stamps.length,
        identifiedBy: ref.identifiedBy,
        businessDate: posted.purchase.business_date,
      },
    });
    if (posted.earned.total > 0) outbox.push({ kind: "cerezas_earned", memberId: member.id, cerezas: posted.earned.total, storeId: store.id });
    return answer(trx, posted, await memberNow(trx, member.id), store, caller, now, flags);
  });
  ctx.push.notify(outbox);
  return result;
};

/** `POST /counter/purchases/:id/reverse` */
export const reverseCounterPurchase: Handler<"counter.reversePurchase"> = async ({ staff, storeId, params, body, ctx, now, request }) => {
  const note = body.note?.trim() ? body.note.trim() : null;
  // the note is kept on the purchase: a number that looks like a cedula does not go there
  if (note && looksLikeCedula(note)) throw invalidField("note");

  const purchase = await ctx.db.selectFrom("purchases").selectAll().where("id", "=", params.id).executeTakeFirst();
  if (!purchase) throw apiError("not_found");
  const purchaseStore = await ctx.db.selectFrom("stores").select("timezone").where("id", "=", purchase.store_id).executeTakeFirst();
  const caller = callerOf(staff, storeId);

  return withMemberLock(ctx.db, purchase.member_id, async (trx, member) => {
    // `409 already_reversed`, `403 reversal_window_closed` (the windows, and whose entry it is), `422 reason_required`
    const result = await reversePurchase(trx, member, purchase, {
      by: caller,
      reason: body.reason,
      note,
      now,
      ...(purchaseStore ? { timeZone: purchaseStore.timezone } : {}),
    });
    const actor = { type: "staff", id: staff.id, role: staff.role } as const;
    const origin = requestOrigin(request);
    await audit(trx, {
      action: "purchase.reversed",
      actor,
      target: { type: "purchase", id: result.purchase.id },
      storeId,
      ...origin,
      details: {
        memberId: member.id,
        purchaseStoreId: result.purchase.store_id,
        reasonCode: body.reason,
        hasNote: note !== null,
        cerezasReversed: result.reversed,
        shortfall: result.shortfall,
        revokedStamps: result.revokedStamps,
        movedStamps: result.movedStamps,
        debtAfter: result.debtAfter,
        releasedRedemptionIds: result.releasedRedemptions.map((redemption) => redemption.id),
      },
    });
    // a reward the member was holding went back into the balance so the reversal could see it
    for (const redemption of result.releasedRedemptions) {
      await audit(trx, {
        action: "redemption.released",
        actor,
        target: { type: "redemption", id: redemption.id },
        storeId,
        ...origin,
        details: { memberId: member.id, rewardId: redemption.reward_id, cost: redemption.cost, cause: "purchase_reversed", purchaseId: result.purchase.id },
      });
    }
    const [view] = await toPurchaseViews(trx, [result.purchase], caller, now);
    if (!view) throw new Error("reversePurchase: the purchase has no view");
    return { purchase: view };
  });
};

/** A store's day is a few hundred tickets at most; the bound only keeps a mistake from reading the table. */
const TODAY_LIMIT = 1000;

/** `GET /counter/today[?scope=mine|store]` */
export const today: Handler<"counter.today"> = async ({ staff, storeId, query, ctx, now }) => {
  const scope = query.scope ?? "mine";
  // the whole store's list is the lead's and the admin's
  if (scope === "store" && staff.role === "cashier") throw apiError("forbidden");
  const store = await storeOf(ctx.db, storeId);
  const date = businessDate(now, store.timezone);

  let rows = ctx.db.selectFrom("purchases").selectAll().where("store_id", "=", store.id).where("business_date", "=", date);
  if (scope === "mine") rows = rows.where("staff_id", "=", staff.id);
  const purchases = await rows.orderBy("created_at", "desc").orderBy("id", "desc").limit(TODAY_LIMIT).execute();

  const posted = purchases.filter((purchase) => purchase.status === "posted");
  // 0002: the hand-overs of the day, voided ones listed and counted apart
  const redemptions = await redemptionsToday(ctx.db, { staff, scope }, store, now);
  return {
    storeId: store.id,
    businessDate: date,
    entries: await toPurchaseViews(ctx.db, purchases, callerOf(staff, storeId), now),
    redemptions: redemptions.entries,
    // what stands: a reversed entry is counted as reversed and adds to nothing else
    totals: {
      purchases: posted.length,
      reversed: purchases.length - posted.length,
      amountCop: posted.reduce((sum, purchase) => sum + purchase.amount_cop, 0),
      cerezas: posted.reduce((sum, purchase) => sum + purchase.cerezas_earned + purchase.stamp_bonus, 0),
      byQr: posted.filter((purchase) => purchase.identified_by === "qr").length,
      byCedula: posted.filter((purchase) => purchase.identified_by === "cedula").length,
      redemptions: redemptions.delivered,
      cerezasRedeemed: redemptions.cerezas,
    },
  };
};
