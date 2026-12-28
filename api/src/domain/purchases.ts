import { sameHmac } from "./members";
import type {
  EarnedBreakdown,
  IdentifiedBy,
  PurchaseReversalView,
  PurchaseView,
  ReversalReason,
  StaffRef,
  StaffRole,
} from "@/src/contract/api";
import {
  CASHIER_REVERSAL_MINUTES,
  MEMBER_DAILY_PURCHASES,
  RULE_VERSION,
  TICKET_MAX_COP,
  TICKET_MIN_COP,
  levelFor,
  placeStampKey,
  ticketPoints,
  tierBonus,
  tierRule,
  type Level,
  type Tier,
} from "@/src/data/rules";

import { withSavepoint, type Queryable, type Trx } from "../db/tx";
import type { MemberRow, PurchaseRow, RedemptionRow, StampRow, StoreRow } from "../db/types";
import { apiError, isUniqueViolation } from "../lib/errors";
import { BUSINESS_TZ, addMinutes, businessDate, endOfBusinessDate } from "../lib/time";
import { currentAccount, currentBalance, postLedger, postStampBonus, takeBack } from "./ledger";
import { releaseAllHolds } from "./redemptions";
import { grantStamp, liveStamps } from "./stamps";
import { staffRefs } from "./staff";
import { currentTierConfig, evaluateTier, heldTier } from "./tiers";
import { counterName } from "./views";

/**
 * Purchases: what the counter registers and what a reversal undoes.
 *
 * Two modules meet here. `counter` registers and reverses (cashier and lead, with their windows);
 * `admin` reverses at any time and lists. Posting and reversing are mirror images, so they live
 * together: a reversal takes back exactly what the ledger says the purchase gave.
 *
 * Everything that writes runs inside `withMemberLock`, with the member row the lock returned.
 * What stays with the callers: the `memberRef`, the idempotent replay (`findPurchaseByIdempotencyKey`
 * before anything else), the audit row, and building the answer.
 */

export type PurchaseStore = Pick<StoreRow, "id" | "market" | "timezone" | "pilot" | "active">;

export type PurchaseStaff = { id: string; cedulaHmac: Buffer | null };

export type NewPurchase = {
  store: PurchaseStore;
  staff: PurchaseStaff;
  /** As typed, for the hand check against Odoo (`receiptRaw` in `lib/receipt.ts`). */
  receiptRaw: string;
  /** Normalised with `requireReceiptRef`. */
  receiptRef: string;
  amountCop: number;
  grainAmountCop?: number;
  identifiedBy: IdentifiedBy;
  idempotencyKey: string;
  now: Date;
};

/** The purchase a retry of the same request already registered, if it did. */
export async function findPurchaseByIdempotencyKey(db: Queryable, idempotencyKey: string): Promise<PurchaseRow | null> {
  const row = await db.selectFrom("purchases").selectAll().where("idempotency_key", "=", idempotencyKey).executeTakeFirst();
  return row ?? null;
}

/**
 * `403 store_not_pilot` unless the store is active and in the pilot: purchases (`assertPurchaseAllowed`)
 * and, since 0003, redemptions at the counter (a till, or the hand-over of a hold) alike.
 */
export function assertStoreOpen(store: Pick<StoreRow, "pilot" | "active">): void {
  if (!store.pilot || !store.active) throw apiError("store_not_pilot");
}

/**
 * `409 receipt_already_registered` when the receipt was reversed with a shortfall (0003): it is burnt
 * and never earns again. The unique index `purchases_receipt_uq` says the same for the rows 0003
 * marked; this also reads the shortfalls recorded before 0003, and answers before the insert.
 */
export async function assertReceiptNotBurnt(db: Queryable, market: string, receiptRef: string): Promise<void> {
  const burnt = await db
    .selectFrom("purchases")
    .select("id")
    .where("market", "=", market)
    .where("receipt_ref", "=", receiptRef)
    .where("status", "=", "reversed")
    .where((eb) => eb.or([eb("receipt_burnt", "=", true), eb("reversal_shortfall", ">", 0)]))
    .limit(1)
    .executeTakeFirst();
  if (burnt) throw apiError("receipt_already_registered");
}

/** Posted purchases of the member on a business date: what the daily limit counts. */
export async function countPurchasesOn(db: Queryable, memberId: string, date: string): Promise<number> {
  const row = await db
    .selectFrom("purchases")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("member_id", "=", memberId)
    .where("business_date", "=", date)
    .where("status", "=", "posted")
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * The rules of registering a purchase, in the order the cashier should hear about them:
 *   `403 store_not_pilot`       the store is not open for the pilot
 *   `403 account_suspended`
 *   `403 self_accrual_blocked`  the cashier's own cedula
 *   `422 amount_out_of_range`   below COP 1.000 or above COP 300.000
 *   `422 grain_exceeds_total`
 *   `429 member_daily_limit`    three posted purchases today already
 * The receipt format is refused earlier, by `requireReceiptRef`; a repeated receipt later, by the
 * unique index, inside `postPurchase`.
 */
export async function assertPurchaseAllowed(trx: Trx, member: MemberRow, input: Pick<NewPurchase, "store" | "staff" | "amountCop" | "grainAmountCop" | "now">): Promise<void> {
  assertStoreOpen(input.store);
  if (member.status !== "active") throw apiError("account_suspended");
  if (sameHmac(input.staff.cedulaHmac ?? null, member.cedula_hmac)) throw apiError("self_accrual_blocked");
  if (!Number.isInteger(input.amountCop) || input.amountCop < TICKET_MIN_COP || input.amountCop > TICKET_MAX_COP) {
    throw apiError("amount_out_of_range", { fields: { amountCop: "out_of_range" } });
  }
  const grain = input.grainAmountCop ?? 0;
  if (!Number.isInteger(grain) || grain < 0) throw apiError("validation_failed", { fields: { grainAmountCop: "invalid" } });
  if (grain > input.amountCop) throw apiError("grain_exceeds_total", { fields: { grainAmountCop: "out_of_range" } });
  const today = businessDate(input.now, input.store.timezone);
  if ((await countPurchasesOn(trx, member.id, today)) >= MEMBER_DAILY_PURCHASES) {
    const seconds = Math.ceil((endOfBusinessDate(today, input.store.timezone).getTime() - input.now.getTime()) / 1000);
    throw apiError("member_daily_limit", { retryAfter: Math.max(1, seconds) });
  }
}

export type PostedPurchase = {
  purchase: PurchaseRow;
  earned: EarnedBreakdown;
  /** Stamps this purchase left (on Monday: the place stamp, the first time at that house). */
  stamps: StampRow[];
  level: { before: Level; after: Level };
  /** Schema 7: the card before and after; the bonus (`earned.tierBonus`) is paid at `before`. */
  tier: { before: Tier; after: Tier };
};

/**
 * Writes a purchase and everything it earns: the row, the cerezas of the ticket (`purchase`, and
 * `grain_bonus` when there are beans), the place stamp and its 20 cerezas the first time at that
 * house, and the member's visit count. Call `assertPurchaseAllowed` first.
 *
 * `409 receipt_already_registered` when the receipt already earned in this country, or was
 * reversed leaving a debt (burnt, 0003). Every ledger row carries `purchase_id`, which is how
 * `reversePurchase` knows what to take back. While the member owes, what this purchase earns pays
 * the debt first (`postLedger`); `earned.debtPaid` says how much.
 */
export async function postPurchase(trx: Trx, member: MemberRow, input: NewPurchase): Promise<PostedPurchase> {
  const { store, staff, now } = input;
  const grain = input.grainAmountCop ?? 0;
  const points = ticketPoints({ amountCop: input.amountCop, grainAmountCop: grain });
  const before = levelFor(await liveStamps(trx, member.id));
  await assertReceiptNotBurnt(trx, store.market, input.receiptRef);
  const debtBefore = (await currentAccount(trx, member.id)).debt;
  // schema 7: the card shown at the till pays its multiplier on this ticket
  const tierConfig = await currentTierConfig(trx);
  const held = (await heldTier(trx, member)).tier;
  const bonus = tierBonus(points.total, tierRule(tierConfig, held).multiplierPermille);

  let purchase: PurchaseRow;
  try {
    purchase = await withSavepoint(trx, () =>
      trx
        .insertInto("purchases")
        .values({
          member_id: member.id,
          store_id: store.id,
          market: store.market,
          business_date: businessDate(now, store.timezone),
          receipt_raw: input.receiptRaw,
          receipt_ref: input.receiptRef,
          amount_cop: input.amountCop,
          grain_amount_cop: grain,
          identified_by: input.identifiedBy,
          cerezas_earned: points.total,
          staff_id: staff.id,
          idempotency_key: input.idempotencyKey,
          rule_version: RULE_VERSION,
          created_at: now,
          tier: held,
          tier_bonus: bonus,
        })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  } catch (error) {
    if (isUniqueViolation(error, "purchases_receipt_uq")) throw apiError("receipt_already_registered");
    if (isUniqueViolation(error, "purchases_idempotency_key_key")) throw apiError("idempotency_key_reused");
    throw error;
  }

  const actor = { type: "staff", id: staff.id } as const;
  const base = { sourceType: "purchase", sourceId: purchase.id, purchaseId: purchase.id, storeId: store.id, actor, at: now } as const;
  // a ticket under COP 1.000 of anything but beans earns nothing, and a zero row is not a row
  if (points.base > 0) await postLedger(trx, member.id, { ...base, kind: "purchase", delta: points.base, labelArgs: { amountCop: input.amountCop } });
  if (points.grainBonus > 0) await postLedger(trx, member.id, { ...base, kind: "grain_bonus", delta: points.grainBonus, labelArgs: { amountCop: grain } });
  // «Bono Plata +7»: its own line, so the books say what the card paid
  if (bonus > 0) await postLedger(trx, member.id, { ...base, kind: "tier_bonus", delta: bonus, labelArgs: { tier: held } });

  const stamps: StampRow[] = [];
  const place = await grantStamp(trx, { memberId: member.id, family: "place", key: placeStampKey(store.id), storeId: store.id, purchaseId: purchase.id, now });
  let stampBonus = 0;
  if (place) {
    stamps.push(place);
    stampBonus += (await postStampBonus(trx, place, actor, now)).delta;
  }
  if (stamps.length > 0) {
    purchase = await trx
      .updateTable("purchases")
      .set({ stamp_bonus: stampBonus, stamps_earned: stamps.length })
      .where("id", "=", purchase.id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  await trx
    .updateTable("members")
    .set((eb) => ({ visits: eb("visits", "+", 1), last_purchase_at: now }))
    .where("id", "=", member.id)
    .execute();

  const after = levelFor(await liveStamps(trx, member.id));
  const debtPaid = debtBefore - (await currentAccount(trx, member.id)).debt;
  // up at once when this purchase makes the member qualify (under the same lock: crossed once)
  const tier = await evaluateTier(trx, member, { now, reason: "purchase", purchaseId: purchase.id, config: tierConfig });
  return {
    purchase,
    earned: {
      base: points.base,
      grainBonus: points.grainBonus,
      prepaidBonus: points.prepaidBonus,
      stampBonus,
      total: points.total + stampBonus + bonus,
      debtPaid,
      // sent only when the card paid something: an answer at Café keeps its schema-3 shape
      ...(bonus > 0 ? { tierBonus: bonus } : {}),
    },
    stamps,
    level: { before, after },
    tier: { before: tier.before, after: tier.after },
  };
}

/* ---------- reversal ---------- */

export type ReversalCaller = {
  id: string;
  role: StaffRole;
  /** The store the session works at. Null for an admin acting from the panel. */
  storeId: string | null;
};

export type ReversalWindow = { allowed: boolean; until: Date | null };

/**
 * May this person still reverse that purchase, and until when?
 *   cashier  their own entry, at their store, for `CASHIER_REVERSAL_MINUTES`
 *   lead     any entry of their store, until the store's business day ends
 *   admin    any entry, any time (`until` is null: there is no limit to show)
 * A purchase that is already reversed is reversible by nobody.
 */
export function reversalWindow(purchase: PurchaseRow, caller: ReversalCaller, now: Date, timeZone: string = BUSINESS_TZ): ReversalWindow {
  const no: ReversalWindow = { allowed: false, until: null };
  if (purchase.status !== "posted") return no;
  if (caller.role === "admin") return { allowed: true, until: null };
  if (caller.storeId !== purchase.store_id) return no;
  let until: Date;
  if (caller.role === "store_lead") until = endOfBusinessDate(purchase.business_date, timeZone);
  else if (caller.role === "cashier" && purchase.staff_id === caller.id) until = addMinutes(purchase.created_at, CASHIER_REVERSAL_MINUTES);
  else return no;
  return now < until ? { allowed: true, until } : no;
}

export type ReversedPurchase = {
  purchase: PurchaseRow;
  /** Cerezas really taken back. */
  reversed: number;
  /** Cerezas already spent: the member's debt from now on (0003). */
  shortfall: number;
  revokedStamps: number;
  /** Stamps handed on to another standing purchase that still earns them (0003). */
  movedStamps: number;
  /** The member's debt after the reversal. */
  debtAfter: number;
  /** Holds put back into the balance so the reversal could see those cerezas. */
  releasedRedemptions: RedemptionRow[];
};

/**
 * The standing purchase that would have earned this stamp had the reversed one not been there:
 * for a place stamp, the member's earliest other posted purchase at that store while the stamp is
 * fresh. Other families have no heir (none is earned at the counter yet): they are revoked.
 */
async function stampHeir(trx: Trx, stamp: StampRow, reversing: PurchaseRow): Promise<PurchaseRow | null> {
  if (stamp.family !== "place" || stamp.stamp_key !== placeStampKey(reversing.store_id)) return null;
  const heir = await trx
    .selectFrom("purchases")
    .selectAll()
    .where("member_id", "=", reversing.member_id)
    .where("store_id", "=", reversing.store_id)
    .where("status", "=", "posted")
    .where("id", "<>", reversing.id)
    .where("created_at", "<", stamp.fresh_until)
    .orderBy("created_at")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return heir ?? null;
}

/**
 * Undoes a purchase. Inside `withMemberLock` of the purchase's member.
 *   `409 already_reversed`
 *   `403 reversal_window_closed`  the caller's window (see `reversalWindow`) has passed, or the
 *                                 entry is not theirs to undo
 *   `422 reason_required`         reason `other` without a note
 *   `403 forbidden`               a cashier whose reversal would come up short (`details.reason:
 *                                 "reversal_shortfall"`, `details.shortfall`): a lead or the admin does it
 *
 * What it does, in this order:
 * 1. Releases any reward the member is holding. Cerezas parked in a hold are outside the balance;
 *    left there, "hold, get reversed, cancel the hold" would keep them.
 * 2. Hands each stamp of the purchase to the standing purchase that still earns it (`stampHeir`,
 *    0003: a second visit to the same house keeps the house's stamp and its 20 cerezas); the rest
 *    are revoked.
 * 3. Takes back what this purchase gave: its ticket rows, and the bonus of every stamp it loses.
 *    Down to zero and never below; what was already spent is the shortfall, which becomes the
 *    member's debt in the same ledger row (later credits pay it first) and burns the receipt.
 * 4. Marks the purchase reversed (which frees its receipt number unless it is burnt) and steps the
 *    member's visit count back.
 */
export async function reversePurchase(
  trx: Trx,
  member: MemberRow,
  purchase: PurchaseRow,
  input: { by: ReversalCaller; reason: ReversalReason; note?: string | null; now: Date; timeZone?: string },
): Promise<ReversedPurchase> {
  const { by, now } = input;
  if (purchase.member_id !== member.id) throw new Error("reversePurchase: the purchase belongs to another member");
  // read it again under the lock: two reversals of the same purchase take turns here
  const current = await trx.selectFrom("purchases").selectAll().where("id", "=", purchase.id).forUpdate().executeTakeFirst();
  if (!current) throw apiError("not_found");
  if (current.status !== "posted") throw apiError("already_reversed");
  if (!reversalWindow(current, by, now, input.timeZone).allowed) throw apiError("reversal_window_closed");
  const note = input.note?.trim() ? input.note.trim().slice(0, 280) : null;
  if (input.reason === "other" && !note) throw apiError("reason_required", { fields: { note: "required" } });

  const actor = { type: "staff", id: by.id } as const;
  const releasedRedemptions = await releaseAllHolds(trx, member.id, actor, now);

  // the ticket: what the purchase itself gave, with the card's bonus (schema 7) taken back exactly
  const ticket = await trx
    .selectFrom("cereza_ledger")
    .select((eb) => eb.fn.sum<string>("delta").as("total"))
    .where("purchase_id", "=", current.id)
    .where("kind", "in", ["purchase", "grain_bonus", "prepaid_bonus", "tier_bonus"])
    .where("delta", ">", 0)
    .executeTakeFirstOrThrow();
  let wanted = Number(ticket.total ?? 0);

  // the stamps: handed on to a purchase that still earns them, or revoked with their bonus
  const stamps = await trx.selectFrom("stamps").selectAll().where("purchase_id", "=", current.id).where("revoked_at", "is", null).execute();
  let revokedStamps = 0;
  let movedStamps = 0;
  for (const stamp of stamps) {
    const bonus = await trx
      .selectFrom("cereza_ledger")
      .select((eb) => eb.fn.sum<string>("delta").as("total"))
      .where("stamp_id", "=", stamp.id)
      .where("kind", "=", "stamp_bonus")
      .where("delta", ">", 0)
      .executeTakeFirstOrThrow();
    const stampBonus = Number(bonus.total ?? 0);
    const heir = await stampHeir(trx, stamp, current);
    if (heir) {
      await trx.updateTable("stamps").set({ purchase_id: heir.id }).where("id", "=", stamp.id).execute();
      await trx
        .updateTable("purchases")
        .set((eb) => ({ stamps_earned: eb("stamps_earned", "+", 1), stamp_bonus: eb("stamp_bonus", "+", stampBonus) }))
        .where("id", "=", heir.id)
        .execute();
      movedStamps += 1;
    } else {
      await trx.updateTable("stamps").set({ revoked_at: now, revoked_reason: "purchase_reversed" }).where("id", "=", stamp.id).execute();
      wanted += stampBonus;
      revokedStamps += 1;
    }
  }

  // a cashier does not leave a member owing: a lead or the admin decides that
  if (by.role === "cashier") {
    const balance = await currentBalance(trx, member.id);
    if (wanted > balance) {
      throw apiError("forbidden", {
        message: "This reversal would take back cerezas already spent; a lead or the admin can do it.",
        details: { reason: "reversal_shortfall", shortfall: wanted - balance },
      });
    }
  }

  const taken = await takeBack(trx, member.id, wanted, {
    kind: "reversal",
    sourceType: "purchase",
    sourceId: current.id,
    purchaseId: current.id,
    storeId: current.store_id,
    actor,
    labelArgs: { reverses: "purchase", amountCop: current.amount_cop },
    at: now,
  });

  const reversed = await trx
    .updateTable("purchases")
    .set({
      status: "reversed",
      reversed_at: now,
      reversed_by: by.id,
      reversal_reason: input.reason,
      reversal_note: note,
      cerezas_reversed: taken.taken,
      reversal_shortfall: taken.shortfall,
      // a shortfall is a debt: the receipt that caused it never earns again
      receipt_burnt: taken.shortfall > 0,
    })
    .where("id", "=", current.id)
    .returningAll()
    .executeTakeFirstOrThrow();

  const last = await trx
    .selectFrom("purchases")
    .select("created_at")
    .where("member_id", "=", member.id)
    .where("status", "=", "posted")
    .orderBy("created_at", "desc")
    .limit(1)
    .executeTakeFirst();
  await trx
    .updateTable("members")
    .set((eb) => ({ visits: eb.fn<number>("greatest", [eb("visits", "-", 1), eb.lit(0)]), last_purchase_at: last?.created_at ?? null }))
    .where("id", "=", member.id)
    .execute();

  // schema 7: a reversal never drops a card on the spot; at most the grace starts
  await evaluateTier(trx, member, { now, reason: "reversal", purchaseId: current.id });
  const debtAfter = (await currentAccount(trx, member.id)).debt;
  return { purchase: reversed, reversed: taken.taken, shortfall: taken.shortfall, revokedStamps, movedStamps, debtAfter, releasedRedemptions };
}

/* ---------- views ---------- */

type MemberFace = Pick<MemberRow, "id" | "name" | "cedula_last4">;

export type PurchaseViewContext = {
  /** Who is looking: decides `reversible` and `reversibleUntil`. */
  caller: ReversalCaller;
  now: Date;
  staff: Map<string, StaffRef>;
  members: Map<string, MemberFace>;
  /** Time zone per store id; a store that is missing reads as Bogotá. */
  timeZones?: Map<string, string>;
};

const UNKNOWN_STAFF = (id: string): StaffRef => ({ id, name: "" });

/** One purchase as the staff sees it. Pure: the maps come from `purchaseViewContext`. */
export function toPurchaseView(row: PurchaseRow, context: PurchaseViewContext): PurchaseView {
  const member = context.members.get(row.member_id);
  const face = counterName(member?.name ?? null);
  const window = reversalWindow(row, context.caller, context.now, context.timeZones?.get(row.store_id));
  const reversal: PurchaseReversalView | null =
    row.status === "reversed" && row.reversed_at && row.reversed_by && row.reversal_reason
      ? {
          at: row.reversed_at.toISOString(),
          by: context.staff.get(row.reversed_by) ?? UNKNOWN_STAFF(row.reversed_by),
          reason: row.reversal_reason,
          note: row.reversal_note,
          cerezasReversed: row.cerezas_reversed ?? 0,
          shortfall: row.reversal_shortfall ?? 0,
        }
      : null;
  return {
    id: row.id,
    storeId: row.store_id,
    businessDate: row.business_date,
    receiptRef: row.receipt_ref,
    amountCop: row.amount_cop,
    grainAmountCop: row.grain_amount_cop,
    cerezasEarned: row.cerezas_earned,
    stampBonus: row.stamp_bonus,
    stampsEarned: row.stamps_earned,
    status: row.status,
    identifiedBy: row.identified_by,
    createdAt: row.created_at.toISOString(),
    staff: context.staff.get(row.staff_id) ?? UNKNOWN_STAFF(row.staff_id),
    memberFirstName: face.firstName,
    memberLastInitial: face.lastInitial,
    memberCedulaLast4: member?.cedula_last4 ?? "",
    reversible: window.allowed,
    reversibleUntil: window.until ? window.until.toISOString() : null,
    reversal,
  };
}

/** Loads, in three queries, what `toPurchaseView` needs for a whole list of purchases. */
export async function purchaseViewContext(db: Queryable, rows: readonly PurchaseRow[], caller: ReversalCaller, now: Date): Promise<PurchaseViewContext> {
  const memberIds = [...new Set(rows.map((row) => row.member_id))];
  const storeIds = [...new Set(rows.map((row) => row.store_id))];
  const [staff, members, stores] = await Promise.all([
    staffRefs(db, rows.flatMap((row) => [row.staff_id, row.reversed_by])),
    memberIds.length > 0 ? db.selectFrom("members").select(["id", "name", "cedula_last4"]).where("id", "in", memberIds).execute() : Promise.resolve([]),
    storeIds.length > 0 ? db.selectFrom("stores").select(["id", "timezone"]).where("id", "in", storeIds).execute() : Promise.resolve([]),
  ]);
  return {
    caller,
    now,
    staff,
    members: new Map(members.map((member) => [member.id, member])),
    timeZones: new Map(stores.map((store) => [store.id, store.timezone])),
  };
}

/** Rows into views, for the counter's list of today, the admin list and the member profile. */
export async function toPurchaseViews(db: Queryable, rows: readonly PurchaseRow[], caller: ReversalCaller, now: Date): Promise<PurchaseView[]> {
  const context = await purchaseViewContext(db, rows, caller, now);
  return rows.map((row) => toPurchaseView(row, context));
}
