import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GENDERS, type Gender } from "@/src/contract/api";
import { FLAG_DEFAULTS } from "@/src/contract/flags";
import {
  CASHIER_REVERSAL_MINUTES,
  MEMBER_DAILY_REDEMPTIONS,
  PERCENT_MIN_RESPONDENTS,
  RULE_VERSION,
  MEMBER_DAILY_PURCHASES,
  REDEMPTION_HOLD_MINUTES,
  RESETS_PER_STAFF_PER_DAY,
  RESET_CODE_ATTEMPTS,
  SETUP_CODE_ATTEMPTS,
  STAMP_BONUS,
  WELCOME_BONUS,
} from "@/src/data/rules";

import { withMemberLock, withTransaction } from "../src/db/tx";
import type { MemberRow, PurchaseRow } from "../src/db/types";
import { postLedger, postLedgerOnce, takeBack } from "../src/domain/ledger";
import { cedulaMatchesMember, findMemberByCedula, findMemberById, findMembersByEmail, nameWords, searchMembersByName } from "../src/domain/members";
import {
  assertPurchaseAllowed,
  countPurchasesOn,
  findPurchaseByIdempotencyKey,
  reversalWindow,
  reversePurchase,
  toPurchaseViews,
  type ReversalCaller,
} from "../src/domain/purchases";
import {
  addDaysToDate,
  daysSinceStart,
  programStart,
  ratio,
  resolveRange,
  suppressAge,
  suppressGender,
  withAnalyticsSnapshot,
} from "../src/domain/analytics";
import {
  activeRedemption,
  consumeRedemption,
  expireStaleRedemptions,
  findRedemptionByIdempotencyKey,
  holdRedemption,
  redeemAtCounter,
  redemptionsOn,
  releaseRedemption,
  settleRedemptions,
  voidRedemption,
  voidWindow,
} from "../src/domain/redemptions";
import { currentRewardValues, exposureOf } from "../src/domain/rewards";
import { issuePasswordReset, redeemPasswordReset } from "../src/domain/resets";
import { issueSetupCode, redeemSetupCodeResult, staffRef, staffRefs } from "../src/domain/staff";
import { liveStamps } from "../src/domain/stamps";
import { buildMemberView, toRedemptionView } from "../src/domain/views";
import { resetCodeHash, setupCodeHash } from "../src/lib/codes";
import { toApiError } from "../src/lib/errors";
import { cedulaHmac } from "../src/lib/cedula";
import { businessDate, endOfBusinessDate } from "../src/lib/time";
import { createTestApp, type TestApp } from "./helpers/app";
import {
  grantConsent,
  makeCampaign,
  makeCandidateRef,
  makeContact,
  makeCounterRedemption,
  makeHeldRedemption,
  makeMember,
  makeMemberRef,
  makePilotStore,
  makePresenceRef,
  makePurchase,
  makeStaff,
  randomCedula,
} from "./helpers/factories";

/**
 * The logic two or more modules share (`api/src/domain`), tested here once so each track builds
 * on something already proven: purchases and their reversal, the redemption state machine, the
 * counter reset code from issue to redeem, and finding a member.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

const MINUTE = 60_000;

async function balanceOf(memberId: string): Promise<number> {
  return (await t.db.selectFrom("members").select("cerezas").where("id", "=", memberId).executeTakeFirstOrThrow()).cerezas;
}

async function ledgerOf(memberId: string): Promise<[string, number, number][]> {
  const rows = await t.db.selectFrom("cereza_ledger").select(["kind", "delta", "balance_after"]).where("member_id", "=", memberId).orderBy("id").execute();
  return rows.map((row) => [row.kind, row.delta, row.balance_after]);
}

function admin(id: string): ReversalCaller {
  return { id, role: "admin", storeId: null };
}

async function reverse(memberId: string, purchase: PurchaseRow, by: ReversalCaller, options: { reason?: "wrong_amount" | "other"; note?: string; now?: Date } = {}) {
  return withMemberLock(t.db, memberId, (trx, member) =>
    reversePurchase(trx, member, purchase, { by, reason: options.reason ?? "wrong_amount", note: options.note ?? null, now: options.now ?? t.clock.now() }),
  );
}

describe("ledger: the two other doors", () => {
  it("postLedgerOnce posts once and hands the first row back to a retry", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const key = crypto.randomUUID();
    const adjust = (memberId: string, delta: number) =>
      withMemberLock(t.db, memberId, (trx) =>
        postLedgerOnce(trx, memberId, { kind: "adjustment", delta, sourceType: "adjustment", sourceId: key, actor: { type: "system" }, note: "cortesía de apertura" }),
      );
    const first = await adjust(member.row.id, 40);
    expect(first.replayed).toBe(false);
    const again = await adjust(member.row.id, 40);
    expect(again).toMatchObject({ replayed: true, row: { id: first.row.id } });
    expect(await balanceOf(member.row.id)).toBe(40);
    // the same key for another amount or another member is not a retry
    await expect(adjust(member.row.id, 50)).rejects.toMatchObject({ code: "idempotency_key_reused" });
    const other = await makeMember(t, { cerezas: 0 });
    await expect(adjust(other.row.id, 40)).rejects.toMatchObject({ code: "idempotency_key_reused" });
    expect(await balanceOf(other.row.id)).toBe(0);
    // two retries arriving together
    const key2 = crypto.randomUUID();
    const racing = await Promise.all(
      [1, 2, 3, 4].map(() =>
        withMemberLock(t.db, member.row.id, (trx) =>
          postLedgerOnce(trx, member.row.id, { kind: "adjustment", delta: 5, sourceType: "adjustment", sourceId: key2, actor: { type: "system" }, note: "una sola vez" }),
        ),
      ),
    );
    expect(racing.filter((result) => !result.replayed)).toHaveLength(1);
    expect(await balanceOf(member.row.id)).toBe(45);
  });

  it("takeBack takes what is left, never more, and records the rest as debt in the same row (0003)", async () => {
    const member = await makeMember(t, { cerezas: 70 });
    const take = (wanted: number, id: string) =>
      withMemberLock(t.db, member.row.id, (trx) => takeBack(trx, member.row.id, wanted, { kind: "reversal", sourceType: "purchase", sourceId: id, actor: { type: "system" } }));
    expect(await take(50, "tb-1")).toMatchObject({ taken: 50, shortfall: 0, row: { delta: -50, balance_after: 20, debt_delta: 0, debt_after: 0 } });
    expect(await take(50, "tb-2")).toMatchObject({ taken: 20, shortfall: 30, row: { delta: -20, balance_after: 0, debt_delta: 30, debt_after: 30 } });
    // balance zero: before 0002 this was a 500, until 0003 a shortfall nobody collected; now it is owed
    expect(await take(50, "tb-3")).toMatchObject({ taken: 0, shortfall: 50, row: { delta: 0, balance_after: 0, debt_delta: 50, debt_after: 80 } });
    expect(await take(0, "tb-4")).toEqual({ row: null, taken: 0, shortfall: 0 });
    expect(await ledgerOf(member.row.id)).toHaveLength(4);
    expect((await t.db.selectFrom("members").select(["cerezas", "debt"]).where("id", "=", member.row.id).executeTakeFirstOrThrow())).toEqual({ cerezas: 0, debt: 80 });
  });

  it("a deadlock or a serialisation failure is 'try again', not a 500", () => {
    expect(toApiError({ code: "40P01" })).toMatchObject({ code: "unavailable", status: 503, retryAfter: 2 });
    expect(toApiError({ code: "40001" })).toMatchObject({ code: "unavailable" });
    expect(toApiError({ code: "42P01" })).toMatchObject({ code: "internal" });
  });
});

describe("finding a member", () => {
  it("by cedula however it is typed, and a deleted account is nobody", async () => {
    const cedula = randomCedula();
    const member = await makeMember(t, { cedula });
    const dotted = `${cedula.slice(0, 1)}.${cedula.slice(1, 4)}.${cedula.slice(4, 7)}.${cedula.slice(7)}`;
    for (const typed of [cedula, dotted, ` 0${cedula} `]) {
      expect((await findMemberByCedula(t.db, t.env.cedulaHmacKey, typed)).member?.id, typed).toBe(member.row.id);
    }
    expect(cedulaMatchesMember(t.env.cedulaHmacKey, dotted, member.row)).toBe(true);
    expect(cedulaMatchesMember(t.env.cedulaHmacKey, randomCedula(), member.row)).toBe(false);
    await expect(findMemberByCedula(t.db, t.env.cedulaHmacKey, "no es una cédula")).rejects.toMatchObject({ code: "validation_failed", fields: { cedula: "invalid" } });

    // an unknown cedula still gives the hash, for the throttle subject
    const nobody = await findMemberByCedula(t.db, t.env.cedulaHmacKey, randomCedula());
    expect(nobody.member).toBeNull();
    expect(nobody.hmac).toHaveLength(32);

    // deleted: the cedula is free again, and the dead row is never returned
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: new Date(), name: null }).where("id", "=", member.row.id).execute();
    expect((await findMemberByCedula(t.db, t.env.cedulaHmacKey, cedula)).member).toBeNull();
    expect(await findMemberById(t.db, member.row.id)).toBeNull();
    const successor = await makeMember(t, { cedula });
    expect((await findMemberByCedula(t.db, t.env.cedulaHmacKey, cedula)).member?.id).toBe(successor.row.id);
  });

  it("staff references come in one query and skip what does not exist", async () => {
    const lead = await makeStaff(t, { role: "store_lead", name: "Marta Ruiz" });
    const refs = await staffRefs(t.db, [lead.row.id, lead.row.id, null, undefined, crypto.randomUUID()]);
    expect([...refs.values()]).toEqual([{ id: lead.row.id, name: "Marta Ruiz" }]);
    expect(await staffRef(t.db, lead.row.id)).toEqual({ id: lead.row.id, name: "Marta Ruiz" });
    expect(await staffRef(t.db, null)).toBeNull();
  });
});

describe("a purchase", () => {
  it("the Saturday checkpoint: sign up, buy COP 50.000, see 170", async () => {
    const member = await makeMember(t);
    const posted = await makePurchase(t, member.row.id, { amountCop: 50_000, receiptRef: "Orden 36725-033-0118" });
    expect(posted.earned).toEqual({ base: 50, grainBonus: 0, prepaidBonus: 0, stampBonus: STAMP_BONUS, total: 70, debtPaid: 0 });
    expect(posted.purchase).toMatchObject({ receipt_ref: "367250330118", receipt_raw: "Orden 36725-033-0118", cerezas_earned: 50, stamp_bonus: 20, stamps_earned: 1, status: "posted" });
    expect(posted.stamps.map((stamp) => stamp.stamp_key)).toEqual(["place:calle-93"]);
    expect(await balanceOf(member.row.id)).toBe(WELCOME_BONUS + 70);
    expect(await ledgerOf(member.row.id)).toEqual([
      ["welcome", 100, 100],
      ["purchase", 50, 150],
      ["stamp_bonus", 20, 170],
    ]);
    const after = await findMemberById(t.db, member.row.id);
    expect(after).toMatchObject({ visits: 1 });
    expect(after?.last_purchase_at).not.toBeNull();

    // the second visit to the same house: cerezas, no stamp
    const second = await makePurchase(t, member.row.id, { amountCop: 12_900 });
    expect(second.earned).toMatchObject({ base: 12, stampBonus: 0, total: 12 });
    expect(second.stamps).toEqual([]);
    expect(await balanceOf(member.row.id)).toBe(182);
  });

  it("beans earn double, as their own ledger row", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const posted = await makePurchase(t, member.row.id, { amountCop: 80_000, grainAmountCop: 60_000 });
    expect(posted.earned).toEqual({ base: 80, grainBonus: 60, prepaidBonus: 0, stampBonus: 20, total: 160, debtPaid: 0 });
    expect(await ledgerOf(member.row.id)).toEqual([
      ["purchase", 80, 80],
      ["grain_bonus", 60, 140],
      ["stamp_bonus", 20, 160],
    ]);
  });

  it("the same receipt earns once, however it is spelled, for whoever tries", async () => {
    const first = await makeMember(t);
    const second = await makeMember(t);
    await makePurchase(t, first.row.id, { receiptRef: "55001-002-0033" });
    for (const spelling of ["55001-002-0033", "55001-2-33", "Orden 55001-002-0033", " 55001 002 0033 ", "orden 55001 - 2 - 0033"]) {
      await expect(makePurchase(t, second.row.id, { receiptRef: spelling }), spelling).rejects.toMatchObject({ code: "receipt_already_registered", status: 409 });
    }
    // the refusal took nothing with it
    expect(await balanceOf(second.row.id)).toBe(WELCOME_BONUS);
    expect(await liveStamps(t.db, second.row.id)).toEqual([]);
    // a fragment, or bare digits, is not a receipt at all (0003: only the Odoo shape)
    for (const fragment of ["0033", "0020033", "33", "550010020033", "0550010020033"]) {
      await expect(makePurchase(t, second.row.id, { receiptRef: fragment }), fragment).rejects.toMatchObject({ code: "receipt_format_invalid", status: 422 });
    }
  });

  it("the rules of the counter, each with its own answer", async () => {
    const cashierCedula = randomCedula();
    const cashier = await makeStaff(t, { role: "cashier", cedula: cashierCedula });
    const staff = { id: cashier.row.id, cedulaHmac: cashier.row.cedula_hmac };
    const member = await makeMember(t);
    const pilot = await t.db.selectFrom("stores").selectAll().where("id", "=", "calle-93").executeTakeFirstOrThrow();
    const other = await t.db.selectFrom("stores").selectAll().where("id", "=", "usaquen").executeTakeFirstOrThrow();
    const now = t.clock.now();
    const check = (memberRow: MemberRow, overrides: Partial<Parameters<typeof assertPurchaseAllowed>[2]> = {}) =>
      withTransaction(t.db, (trx) => assertPurchaseAllowed(trx, memberRow, { store: pilot, staff, amountCop: 50_000, now, ...overrides }));

    await expect(check(member.row)).resolves.toBeUndefined();
    await expect(check(member.row, { store: other })).rejects.toMatchObject({ code: "store_not_pilot", status: 403 });
    await expect(check(member.row, { amountCop: 999 })).rejects.toMatchObject({ code: "amount_out_of_range", status: 422 });
    await expect(check(member.row, { amountCop: 300_001 })).rejects.toMatchObject({ code: "amount_out_of_range" });
    await expect(check(member.row, { amountCop: 300_000 })).resolves.toBeUndefined();
    await expect(check(member.row, { amountCop: 10_000, grainAmountCop: 10_001 })).rejects.toMatchObject({ code: "grain_exceeds_total" });

    const self = await makeMember(t, { cedula: cashierCedula });
    await expect(check(self.row)).rejects.toMatchObject({ code: "self_accrual_blocked", status: 403 });
    const suspended = await makeMember(t, { status: "suspended" });
    await expect(check(suspended.row)).rejects.toMatchObject({ code: "account_suspended" });

    for (let index = 0; index < MEMBER_DAILY_PURCHASES; index += 1) await makePurchase(t, member.row.id, { staffId: cashier.row.id });
    expect(await countPurchasesOn(t.db, member.row.id, businessDate(now))).toBe(3);
    const fourth = check(member.row);
    await expect(fourth).rejects.toMatchObject({ code: "member_daily_limit", status: 429 });
    await expect(check(member.row)).rejects.toSatisfy((error: { retryAfter?: number }) => (error.retryAfter ?? 0) > 0 && (error.retryAfter ?? 0) <= 86_400);
    // tomorrow is another day
    await expect(check(member.row, { now: new Date(now.getTime() + 24 * 60 * MINUTE) })).resolves.toBeUndefined();
  });

  it("a retry with the same Idempotency-Key finds the first purchase", async () => {
    const member = await makeMember(t);
    const posted = await makePurchase(t, member.row.id);
    expect((await findPurchaseByIdempotencyKey(t.db, posted.purchase.idempotency_key))?.id).toBe(posted.purchase.id);
    expect(await findPurchaseByIdempotencyKey(t.db, crypto.randomUUID())).toBeNull();
  });
});

describe("reversing a purchase", () => {
  it("takes back the cerezas and the stamp, frees the receipt and steps the visit back", async () => {
    const member = await makeMember(t);
    const posted = await makePurchase(t, member.row.id, { amountCop: 50_000, receiptRef: "61001-001-0001" });
    const boss = await makeStaff(t, { role: "admin" });
    const result = await reverse(member.row.id, posted.purchase, admin(boss.row.id), { reason: "other", note: "  se registró al cliente equivocado  " });
    expect(result).toMatchObject({ reversed: 70, shortfall: 0, revokedStamps: 1, releasedRedemptions: [] });
    expect(result.purchase).toMatchObject({ status: "reversed", reversed_by: boss.row.id, reversal_reason: "other", reversal_note: "se registró al cliente equivocado", cerezas_reversed: 70, reversal_shortfall: 0 });
    expect(await balanceOf(member.row.id)).toBe(WELCOME_BONUS);
    expect(await ledgerOf(member.row.id)).toEqual([
      ["welcome", 100, 100],
      ["purchase", 50, 150],
      ["stamp_bonus", 20, 170],
      ["reversal", -70, 100],
    ]);
    expect(await liveStamps(t.db, member.row.id)).toEqual([]);
    expect(await findMemberById(t.db, member.row.id)).toMatchObject({ visits: 0, last_purchase_at: null });
    // the receipt can be registered again, for the right member, and the stamp is a first time again
    const again = await makePurchase(t, member.row.id, { receiptRef: "61001-001-0001" });
    expect(again.stamps).toHaveLength(1);
    // a second reversal of the same purchase
    await expect(reverse(member.row.id, posted.purchase, admin(boss.row.id))).rejects.toMatchObject({ code: "already_reversed", status: 409 });
  });

  it("TRAP 1: a purchase whose cerezas were all spent is reversed with a shortfall (the member's debt, 0003), not a 500", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const posted = await makePurchase(t, member.row.id, { amountCop: 50_000 });
    // everything is spent
    await withMemberLock(t.db, member.row.id, (trx) =>
      postLedger(trx, member.row.id, { kind: "adjustment", delta: -70, sourceType: "adjustment", sourceId: crypto.randomUUID(), actor: { type: "system" }, note: "gastado" }),
    );
    expect(await balanceOf(member.row.id)).toBe(0);
    const boss = await makeStaff(t, { role: "admin" });
    const result = await reverse(member.row.id, posted.purchase, admin(boss.row.id));
    expect(result).toMatchObject({ reversed: 0, shortfall: 70 });
    expect(result.purchase).toMatchObject({ status: "reversed", cerezas_reversed: 0, reversal_shortfall: 70 });
    expect(await balanceOf(member.row.id)).toBe(0);
    // one row records the debt: nothing taken, 70 owed
    expect((await ledgerOf(member.row.id)).map(([kind]) => kind)).toEqual(["purchase", "stamp_bonus", "adjustment", "reversal"]);
    expect((await t.db.selectFrom("members").select("debt").where("id", "=", member.row.id).executeTakeFirstOrThrow()).debt).toBe(70);
  });

  it("partly spent: takes what is left and records the rest", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const posted = await makePurchase(t, member.row.id, { amountCop: 50_000 });
    await withMemberLock(t.db, member.row.id, (trx) =>
      postLedger(trx, member.row.id, { kind: "adjustment", delta: -45, sourceType: "adjustment", sourceId: crypto.randomUUID(), actor: { type: "system" }, note: "gastado" }),
    );
    const boss = await makeStaff(t, { role: "admin" });
    expect(await reverse(member.row.id, posted.purchase, admin(boss.row.id))).toMatchObject({ reversed: 25, shortfall: 45 });
    expect(await balanceOf(member.row.id)).toBe(0);
  });

  it("TRAP 2: cerezas parked in a held reward do not escape the reversal", async () => {
    // welcome 100 + purchase 230 + stamp 20 = 350; hold a cappuccino (300): balance 50
    const member = await makeMember(t, { verificationLevel: 1 });
    const posted = await makePurchase(t, member.row.id, { amountCop: 230_000 });
    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "cappuccino" });
    expect(await balanceOf(member.row.id)).toBe(50);

    const boss = await makeStaff(t, { role: "admin" });
    const result = await reverse(member.row.id, posted.purchase, admin(boss.row.id));
    // the hold went back first, so the reversal could take all 250
    expect(result).toMatchObject({ reversed: 250, shortfall: 0 });
    expect(result.releasedRedemptions.map((row) => [row.id, row.status])).toEqual([[hold.id, "released"]]);
    expect(await balanceOf(member.row.id)).toBe(WELCOME_BONUS);
    expect((await ledgerOf(member.row.id)).slice(-3)).toEqual([
      ["redemption", -300, 50],
      ["redemption_release", 300, 350],
      ["reversal", -250, 100],
    ]);
    // cancelling the hold afterwards gives nothing back a second time
    await expect(withMemberLock(t.db, member.row.id, (trx) => releaseRedemption(trx, member.row.id, hold.id, t.clock.now()))).rejects.toMatchObject({ code: "redemption_not_active" });
    expect(await balanceOf(member.row.id)).toBe(WELCOME_BONUS);
    expect(await activeRedemption(t.db, member.row.id, t.clock.now())).toBeNull();
  });

  it("who may reverse, and until when", async () => {
    const cashier = await makeStaff(t, { role: "cashier" });
    const colleague = await makeStaff(t, { role: "cashier" });
    const lead = await makeStaff(t, { role: "store_lead" });
    const boss = await makeStaff(t, { role: "admin" });
    const member = await makeMember(t);
    // 10:00 in Bogotá
    const at = new Date("2026-11-30T15:00:00.000Z");
    const { purchase } = await makePurchase(t, member.row.id, { staffId: cashier.row.id, at });
    const after = (minutes: number) => new Date(at.getTime() + minutes * MINUTE);
    const own: ReversalCaller = { id: cashier.row.id, role: "cashier", storeId: "calle-93" };

    expect(reversalWindow(purchase, own, after(1))).toEqual({ allowed: true, until: after(CASHIER_REVERSAL_MINUTES) });
    expect(reversalWindow(purchase, own, after(CASHIER_REVERSAL_MINUTES))).toEqual({ allowed: false, until: null });
    // somebody else's entry, or their own entry seen from another store
    expect(reversalWindow(purchase, { id: colleague.row.id, role: "cashier", storeId: "calle-93" }, after(1)).allowed).toBe(false);
    expect(reversalWindow(purchase, { ...own, storeId: "zona-g" }, after(1)).allowed).toBe(false);
    // the lead: their store, until the business day ends (midnight in Bogotá is 05:00 UTC)
    const leadAt93: ReversalCaller = { id: lead.row.id, role: "store_lead", storeId: "calle-93" };
    expect(reversalWindow(purchase, leadAt93, after(600))).toEqual({ allowed: true, until: new Date("2026-12-01T05:00:00.000Z") });
    expect(reversalWindow(purchase, leadAt93, new Date("2026-12-01T05:00:00.000Z")).allowed).toBe(false);
    expect(reversalWindow(purchase, { ...leadAt93, storeId: "zona-g" }, after(1)).allowed).toBe(false);
    // the admin: any time, no limit to show
    expect(reversalWindow(purchase, admin(boss.row.id), after(60 * 24 * 30))).toEqual({ allowed: true, until: null });

    // enforced, not only reported
    await expect(reverse(member.row.id, purchase, own, { now: after(16) })).rejects.toMatchObject({ code: "reversal_window_closed", status: 403 });
    await expect(reverse(member.row.id, purchase, own, { now: after(5), reason: "other" })).rejects.toMatchObject({ code: "reason_required", status: 422 });
    const done = await reverse(member.row.id, purchase, own, { now: after(5) });
    expect(done.purchase.status).toBe("reversed");
    expect(reversalWindow(done.purchase, admin(boss.row.id), after(6))).toEqual({ allowed: false, until: null });
  });

  it("the view each caller gets", async () => {
    const cashier = await makeStaff(t, { role: "cashier", name: "Camilo Peña" });
    const boss = await makeStaff(t, { role: "admin", name: "Ana Torres" });
    const member = await makeMember(t, { name: "Laura Gómez Ruiz", cedula: "1032456789" });
    const first = await makePurchase(t, member.row.id, { staffId: cashier.row.id, amountCop: 42_000 });
    const second = await makePurchase(t, member.row.id, { staffId: cashier.row.id, amountCop: 9_000 });
    await reverse(member.row.id, second.purchase, admin(boss.row.id), { reason: "other", note: "valor mal digitado" });
    const rows = await t.db.selectFrom("purchases").selectAll().where("member_id", "=", member.row.id).orderBy("created_at").execute();

    const forCashier = await toPurchaseViews(t.db, rows, { id: cashier.row.id, role: "cashier", storeId: "calle-93" }, t.clock.now());
    expect(forCashier[0]).toMatchObject({
      id: first.purchase.id,
      storeId: "calle-93",
      amountCop: 42_000,
      cerezasEarned: 42,
      stampBonus: 20,
      stampsEarned: 1,
      status: "posted",
      staff: { id: cashier.row.id, name: "Camilo Peña" },
      memberFirstName: "Laura",
      memberLastInitial: "G.",
      memberCedulaLast4: "6789",
      reversible: true,
      reversal: null,
    });
    expect(typeof forCashier[0]?.reversibleUntil).toBe("string");
    expect(forCashier[1]).toMatchObject({
      status: "reversed",
      reversible: false,
      reversibleUntil: null,
      reversal: { by: { id: boss.row.id, name: "Ana Torres" }, reason: "other", note: "valor mal digitado", cerezasReversed: 9, shortfall: 0 },
    });
    // the same row for the admin: reversible with no limit
    const forAdmin = await toPurchaseViews(t.db, rows, admin(boss.row.id), t.clock.now());
    expect(forAdmin[0]).toMatchObject({ reversible: true, reversibleUntil: null });
    // nothing the staff should not copy down
    expect(JSON.stringify(forAdmin)).not.toContain("1032456789");
    expect(JSON.stringify(forAdmin)).not.toContain("Ruiz");
    expect(await toPurchaseViews(t.db, [], admin(boss.row.id), t.clock.now())).toEqual([]);
  });
});

describe("a redemption", () => {
  const hold = (member: MemberRow, rewardId: string, key: string = crypto.randomUUID(), now: Date = t.clock.now()) =>
    withMemberLock(t.db, member.id, (trx, row) => holdRedemption(trx, row, { rewardId, idempotencyKey: key, now }));

  it("holds the cerezas, shows up on the member, and the counter hands it over", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 200 });
    const cashier = await makeStaff(t, { role: "cashier" });
    const { redemption, replayed } = await hold(member.row, "invite");
    expect(replayed).toBe(false);
    expect(redemption).toMatchObject({ status: "held", reward_id: "invite", cost: 150 });
    expect(redemption.expires_at.getTime() - redemption.created_at.getTime()).toBe(REDEMPTION_HOLD_MINUTES * MINUTE);
    expect(await balanceOf(member.row.id)).toBe(50);

    const flags = await t.ctx.flags.all();
    const waiting = await buildMemberView(t.db, member.row.id, { now: t.clock.now(), flags });
    expect(waiting.activeRedemptionId).toBe(redemption.id);
    const ledgerBefore = waiting.lastLedgerId;

    const consumed = await withMemberLock(t.db, member.row.id, (trx) =>
      consumeRedemption(trx, member.row.id, redemption.id, { staffId: cashier.row.id, storeId: "calle-93", now: t.clock.now() }),
    );
    expect(consumed).toMatchObject({ status: "consumed", consumed_by: cashier.row.id, consumed_store_id: "calle-93" });
    // handing it over writes no ledger row: the polling app learns it from activeRedemptionId
    const after = await buildMemberView(t.db, member.row.id, { now: t.clock.now(), flags });
    expect(after.lastLedgerId).toBe(ledgerBefore);
    expect(after.activeRedemptionId).toBeNull();
    expect(after.cerezas).toBe(50);
    // twice is once
    await expect(
      withMemberLock(t.db, member.row.id, (trx) => consumeRedemption(trx, member.row.id, redemption.id, { staffId: cashier.row.id, storeId: "calle-93", now: t.clock.now() })),
    ).rejects.toMatchObject({ code: "redemption_not_active", status: 409 });
  });

  it("refuses for each reason, in order, and takes nothing", async () => {
    const level0 = await makeMember(t, { cerezas: 400 });
    await expect(hold(level0.row, "invite")).rejects.toMatchObject({ code: "verification_required", status: 403, details: { requiredLevel: 1, currentLevel: 0 } });
    const level1 = await makeMember(t, { verificationLevel: 1, cerezas: 1200 });
    // the bag asks for level 2
    await expect(hold(level1.row, "bagPaz")).rejects.toMatchObject({ code: "verification_required", details: { requiredLevel: 2, currentLevel: 1 } });
    await expect(hold(level1.row, "unicornio")).rejects.toMatchObject({ code: "validation_failed", fields: { rewardId: "invalid" } });

    const until = new Date(t.clock.now().getTime() + 3_600_000);
    await t.db.updateTable("members").set({ redemptions_frozen_until: until }).where("id", "=", level1.row.id).execute();
    await expect(hold(level1.row, "invite")).rejects.toMatchObject({ code: "redemptions_frozen", details: { until: until.toISOString() } });
    await t.db.updateTable("members").set({ redemptions_frozen_until: null }).where("id", "=", level1.row.id).execute();

    const poor = await makeMember(t, { verificationLevel: 1, cerezas: 120 });
    await expect(hold(poor.row, "invite")).rejects.toMatchObject({ code: "insufficient_cerezas", status: 409, details: { missing: 30 } });
    expect(await balanceOf(poor.row.id)).toBe(120);
    expect(await t.db.selectFrom("redemptions").select("id").where("member_id", "=", poor.row.id).execute()).toEqual([]);

    await hold(level1.row, "invite");
    await expect(hold(level1.row, "cappuccino")).rejects.toMatchObject({ code: "redemption_already_active", status: 409 });
    expect(await balanceOf(level1.row.id)).toBe(1050);
  });

  it("the same Idempotency-Key is the same hold; two taps at once make one", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    const key = crypto.randomUUID();
    const first = await hold(member.row, "invite", key);
    const again = await hold(member.row, "invite", key);
    expect(again).toMatchObject({ replayed: true, redemption: { id: first.redemption.id } });
    expect(await balanceOf(member.row.id)).toBe(250);
    await expect(hold(member.row, "cappuccino", key)).rejects.toMatchObject({ code: "idempotency_key_reused" });

    const eager = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    const taps = await Promise.allSettled([hold(eager.row, "invite"), hold(eager.row, "invite"), hold(eager.row, "invite")]);
    expect(taps.filter((tap) => tap.status === "fulfilled")).toHaveLength(1);
    expect(await balanceOf(eager.row.id)).toBe(250);
  });

  it("the member can let it go, and only their own", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 200 });
    const stranger = await makeMember(t, { verificationLevel: 1, cerezas: 200 });
    const held = await makeHeldRedemption(t, member.row.id);
    await expect(withMemberLock(t.db, stranger.row.id, (trx) => releaseRedemption(trx, stranger.row.id, held.id, t.clock.now()))).rejects.toMatchObject({ code: "not_found" });
    const released = await withMemberLock(t.db, member.row.id, (trx) => releaseRedemption(trx, member.row.id, held.id, t.clock.now()));
    expect(released).toMatchObject({ status: "released" });
    expect(released.closed_at).not.toBeNull();
    expect(await balanceOf(member.row.id)).toBe(200);
    expect((await ledgerOf(member.row.id)).slice(-2)).toEqual([
      ["redemption", -150, 50],
      ["redemption_release", 150, 200],
    ]);
  });

  it("ten minutes later it has expired: the cerezas come back and the next hold goes through", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 200 });
    const cashier = await makeStaff(t, { role: "cashier" });
    const held = await makeHeldRedemption(t, member.row.id);
    t.clock.advance((REDEMPTION_HOLD_MINUTES + 1) * MINUTE);
    const now = t.clock.now();
    // out of time is not waiting, even before anything settled it
    expect(await activeRedemption(t.db, member.row.id, now)).toBeNull();
    expect((await buildMemberView(t.db, member.row.id, { now, flags: await t.ctx.flags.all() })).activeRedemptionId).toBeNull();
    // the counter cannot hand over a reward that ran out; that request does not settle it either (it failed)
    await expect(
      withMemberLock(t.db, member.row.id, (trx) => consumeRedemption(trx, member.row.id, held.id, { staffId: cashier.row.id, storeId: "calle-93", now })),
    ).rejects.toMatchObject({ code: "redemption_not_active" });
    expect(await balanceOf(member.row.id)).toBe(50);

    // a read settles it, once
    expect(await settleRedemptions(t.db, member.row.id, now)).toBe(true);
    expect(await settleRedemptions(t.db, member.row.id, now)).toBe(false);
    expect(await balanceOf(member.row.id)).toBe(200);
    const row = await t.db.selectFrom("redemptions").selectAll().where("id", "=", held.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("expired");
    const logged = await t.db.selectFrom("audit_log").select(["action", "actor_type", "target_id"]).where("target_id", "=", held.id).execute();
    expect(logged).toEqual([{ action: "redemption.expired", actor_type: "system", target_id: held.id }]);

    // and a hold over a stale one settles it by itself: the unique index never blocks for ever
    const again = await makeHeldRedemption(t, member.row.id);
    t.clock.advance((REDEMPTION_HOLD_MINUTES + 1) * MINUTE);
    const third = await makeHeldRedemption(t, member.row.id);
    expect(third.id).not.toBe(again.id);
    expect(await balanceOf(member.row.id)).toBe(50);
    expect(await withMemberLock(t.db, member.row.id, (trx) => expireStaleRedemptions(trx, member.row.id, t.clock.now()))).toEqual([]);
  });
});

describe("the counter reset code, from the counter module to the auth module", () => {
  const checks = { originalDocument: true, photoMatches: true, nameMatches: true };
  const issue = (memberId: string, staffId: string, now: Date = t.clock.now(), ticked = checks) =>
    withMemberLock(t.db, memberId, (trx, member) => issuePasswordReset(trx, { member, staffId, storeId: "calle-93", checks: ticked, keys: t.env, now }));
  const redeem = (memberId: string, code: string, now: Date = t.clock.now()) =>
    withMemberLock(t.db, memberId, (trx, member) => redeemPasswordReset(trx, member, code, t.env, now));

  it("the code one module issues is the code the other accepts, once", async () => {
    const lead = await makeStaff(t, { role: "store_lead" });
    const member = await makeMember(t);
    const issued = await issue(member.row.id, lead.row.id);
    expect(issued.code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    const stored = await t.db.selectFrom("password_resets").selectAll().where("id", "=", issued.id).executeTakeFirstOrThrow();
    expect(stored.code_hash.equals(resetCodeHash(t.env, issued.code))).toBe(true);
    expect(JSON.stringify({ ...stored, code_hash: stored.code_hash.toString("hex") })).not.toContain(issued.code);
    expect(stored.checks).toEqual(checks);

    // as a person types it: lower case, with a dash
    const typed = `${issued.code.slice(0, 4).toLowerCase()}-${issued.code.slice(4).toLowerCase()}`;
    expect(await redeem(member.row.id, typed)).toEqual({ ok: true, resetId: issued.id, issuedBy: lead.row.id });
    expect(await redeem(member.row.id, issued.code)).toEqual({ ok: false });
  });

  it("a setup code is not a reset code, and neither key is the cedula key", () => {
    const code = "K7M2Q9XW";
    expect(resetCodeHash(t.env, code).equals(setupCodeHash(t.env, code))).toBe(false);
    expect(resetCodeHash(t.env, code).equals(resetCodeHash({ passwordPepper: t.env.cedulaHmacKey }, code))).toBe(false);
    expect(resetCodeHash(t.env, "k7m2-q9xw").equals(resetCodeHash(t.env, code))).toBe(true);
  });

  it("wrong guesses are counted and survive the refusal; the fifth kills the code", async () => {
    const lead = await makeStaff(t, { role: "store_lead" });
    const member = await makeMember(t);
    const issued = await issue(member.row.id, lead.row.id);
    for (let guess = 0; guess < RESET_CODE_ATTEMPTS; guess += 1) expect(await redeem(member.row.id, "AAAAAAAA")).toEqual({ ok: false });
    const row = await t.db.selectFrom("password_resets").select("attempts").where("id", "=", issued.id).executeTakeFirstOrThrow();
    expect(row.attempts).toBe(RESET_CODE_ATTEMPTS);
    expect(await redeem(member.row.id, issued.code)).toEqual({ ok: false });
  });

  it("expires in fifteen minutes; a new code cancels the old one", async () => {
    const lead = await makeStaff(t, { role: "store_lead" });
    const member = await makeMember(t);
    const first = await issue(member.row.id, lead.row.id);
    expect(await redeem(member.row.id, first.code, new Date(t.clock.now().getTime() + 16 * MINUTE))).toEqual({ ok: false });
    // ran out unused: the member is not locked out of a second one
    const second = await issue(member.row.id, lead.row.id);
    expect(await redeem(member.row.id, first.code)).toEqual({ ok: false });
    expect(await redeem(member.row.id, second.code)).toMatchObject({ ok: true });
    expect(await redeem(await (async () => (await makeMember(t)).row.id)(), second.code)).toEqual({ ok: false });
  });

  it("the limits: every check ticked, three a day per staff member, one used reset per member per day", async () => {
    const lead = await makeStaff(t, { role: "store_lead" });
    const member = await makeMember(t);
    await expect(issue(member.row.id, lead.row.id, t.clock.now(), { ...checks, photoMatches: false })).rejects.toMatchObject({ code: "checks_incomplete", status: 422 });

    const used = await issue(member.row.id, lead.row.id);
    expect(await redeem(member.row.id, used.code)).toMatchObject({ ok: true });
    const otherLead = await makeStaff(t, { role: "store_lead" });
    await expect(issue(member.row.id, otherLead.row.id)).rejects.toMatchObject({ code: "reset_limit", status: 429 });
    await expect(issue(member.row.id, otherLead.row.id)).rejects.toSatisfy((error: { retryAfter?: number }) => (error.retryAfter ?? 0) > 23 * 3600);
    const tomorrow = new Date(t.clock.now().getTime() + 24 * 60 * MINUTE + 1000);
    await expect(issue(member.row.id, otherLead.row.id, tomorrow)).resolves.toMatchObject({ code: expect.any(String) });

    const busy = await makeStaff(t, { role: "store_lead" });
    for (let index = 0; index < RESETS_PER_STAFF_PER_DAY; index += 1) await issue((await makeMember(t)).row.id, busy.row.id);
    await expect(issue((await makeMember(t)).row.id, busy.row.id)).rejects.toMatchObject({ code: "reset_limit" });
  });
});

describe("the staff setup code, from the admin module to the staff module", () => {
  it("is issued once, erases the password, and is redeemed once", async () => {
    const person = await makeStaff(t, { role: "cashier" });
    const issued = await withTransaction(t.db, (trx) => issueSetupCode(trx, person.row.id, t.env, t.clock.now()));
    const row = async () => t.db.selectFrom("staff_users").selectAll().where("id", "=", person.row.id).executeTakeFirstOrThrow();
    expect(await row()).toMatchObject({ password_hash: null, must_change_password: true, setup_code_attempts: 0 });
    expect((await row()).setup_code_hash?.equals(setupCodeHash(t.env, issued.code))).toBe(true);

    const redeem = async (code: string, now: Date = t.clock.now()) => {
      const current = await row();
      return withTransaction(t.db, (trx) => redeemSetupCodeResult(trx, current, code, t.env, now));
    };
    expect(await redeem("AAAAAAAA")).toBe(false);
    expect((await row()).setup_code_attempts).toBe(1);
    expect(await redeem(issued.code, new Date(issued.expiresAt.getTime() + 1))).toBe(false);
    expect(await redeem(issued.code.toLowerCase())).toBe(true);
    expect(await row()).toMatchObject({ setup_code_hash: null, setup_code_expires_at: null });
    expect(await redeem(issued.code)).toBe(false);

    const second = await withTransaction(t.db, (trx) => issueSetupCode(trx, person.row.id, t.env, t.clock.now()));
    for (let guess = 0; guess < SETUP_CODE_ATTEMPTS; guess += 1) expect(await redeem("BBBBBBBB")).toBe(false);
    expect(await redeem(second.code)).toBe(false);
    await expect(withTransaction(t.db, (trx) => issueSetupCode(trx, crypto.randomUUID(), t.env, t.clock.now()))).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("the factories every track shares", () => {
  it("make a member reference the counter accepts, a consent row and a campaign", async () => {
    const member = await makeMember(t);
    const cashier = await makeStaff(t, { role: "cashier" });
    const ref = makeMemberRef(t, { memberId: member.row.id, staffId: cashier.row.id });
    expect(t.ctx.tokens.verifyMemberRef(ref, { staffId: cashier.row.id, storeId: "calle-93" }, t.clock.now())).toMatchObject({ memberId: member.row.id, identifiedBy: "qr" });

    await grantConsent(t, member.row.id, "personalisation");
    await grantConsent(t, member.row.id, "marketing_email", false);
    const view = await buildMemberView(t.db, member.row.id, { now: t.clock.now(), flags: await t.ctx.flags.all() });
    expect(view.consents.personalisation).toMatchObject({ granted: true, policyVersion: "test-1" });
    expect(view.consents.marketing_email.granted).toBe(false);

    const campaign = await makeCampaign(t, { name: "Bienvenida", audience: { levels: ["rumbo"] } });
    expect(campaign).toMatchObject({ status: "active", surface: "home_card", audience: { levels: ["rumbo"] }, content: { es: { title: "Hola" } } });
  });
});

/* ------------------------------------------------------------------ */
/* 0002: the shared helpers of the dashboard, the counter redemption   */
/* and the profile details                                             */
/* ------------------------------------------------------------------ */

const HOUR = 60 * MINUTE;
const DAY_MS = 24 * HOUR;
const STORE_93 = { id: "calle-93", timezone: "America/Bogota" };

/** Stands the app's clock at noon in Bogotá tomorrow: far from midnight, so "today" means one date. */
function standAtNoon(): Date {
  const tomorrow = businessDate(new Date(Date.now() + DAY_MS));
  t.clock.advance(new Date(`${tomorrow}T12:00:00-05:00`).getTime() - Date.now());
  return t.clock.now();
}

type TillOptions = { rewardId?: string; proof?: Buffer; key?: string; staff?: { id: string; cedulaHmac: Buffer | null }; now?: Date };

async function tillRedeem(memberId: string, staffId: string, options: TillOptions = {}) {
  return withMemberLock(t.db, memberId, (trx, member) =>
    redeemAtCounter(trx, member, {
      rewardId: options.rewardId ?? "invite",
      idempotencyKey: options.key ?? crypto.randomUUID(),
      presence: { proof: options.proof ?? crypto.getRandomValues(Buffer.alloc(16)), input: "keyboard" },
      staff: options.staff ?? { id: staffId, cedulaHmac: null },
      store: STORE_93,
      now: options.now ?? t.clock.now(),
    }),
  );
}

describe("0002: a redemption started at the till", () => {
  it("is delivered in one step: proved by the code, valued in pesos, with its ledger row at the store", async () => {
    standAtNoon();
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    const cashier = await makeStaff(t, { role: "cashier" });
    const proof = Buffer.alloc(16, 0x2a);
    const key = crypto.randomUUID();
    const row = await tillRedeem(member.row.id, cashier.row.id, { proof, key });
    expect(row).toMatchObject({
      status: "consumed",
      reward_id: "invite",
      cost: 150,
      initiated_by: "counter",
      presence_input: "keyboard",
      value_cop: 12_500,
      cost_cop: null,
      consumed_by: cashier.row.id,
      consumed_store_id: "calle-93",
      voided_at: null,
      rule_version: RULE_VERSION,
    });
    expect(row.presence_proof?.equals(proof)).toBe(true);
    expect(row.expires_at.getTime()).toBeGreaterThan(row.created_at.getTime());
    expect(await balanceOf(member.row.id)).toBe(250);
    const last = await t.db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", member.row.id).orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(last).toMatchObject({ kind: "redemption", delta: -150, store_id: "calle-93", actor_type: "staff", actor_id: cashier.row.id, redemption_id: row.id });
    expect(toRedemptionView(row)).toMatchObject({ status: "consumed", initiatedBy: "counter", voidedAt: null });

    expect((await findRedemptionByIdempotencyKey(t.db, key))?.id).toBe(row.id);
    expect(await findRedemptionByIdempotencyKey(t.db, crypto.randomUUID())).toBeNull();
  });

  it("one code pays for one reward, whoever it is offered for", async () => {
    standAtNoon();
    const cashier = await makeStaff(t, { role: "cashier" });
    const proof = Buffer.alloc(16, 0x3b);
    const first = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const second = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    await tillRedeem(first.row.id, cashier.row.id, { proof });
    await expect(tillRedeem(second.row.id, cashier.row.id, { proof })).rejects.toMatchObject({ code: "presence_used", status: 409 });
    expect(await balanceOf(second.row.id)).toBe(300);
  });

  it("refuses for each reason, in order, and takes nothing", async () => {
    const now = standAtNoon();
    const cashier = await makeStaff(t, { role: "cashier" });

    const suspended = await makeMember(t, { verificationLevel: 1, cerezas: 400, status: "suspended" });
    await expect(tillRedeem(suspended.row.id, cashier.row.id)).rejects.toMatchObject({ code: "account_suspended", status: 403 });

    // the cashier's own account: before anything else about the reward
    const own = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    const ownStaff = { id: cashier.row.id, cedulaHmac: cedulaHmac(t.env.cedulaHmacKey, own.cedula) };
    await expect(tillRedeem(own.row.id, cashier.row.id, { staff: ownStaff, rewardId: "unicornio" })).rejects.toMatchObject({ code: "self_redemption_blocked", status: 403 });

    const member = await makeMember(t, { verificationLevel: 1, cerezas: 1200 });
    await expect(tillRedeem(member.row.id, cashier.row.id, { rewardId: "unicornio" })).rejects.toMatchObject({ code: "validation_failed", fields: { rewardId: "invalid" } });
    await expect(tillRedeem(member.row.id, cashier.row.id, { rewardId: "bagPaz" })).rejects.toMatchObject({ code: "verification_required", details: { requiredLevel: 2, currentLevel: 1 } });
    const level0 = await makeMember(t, { cerezas: 400 });
    await expect(tillRedeem(level0.row.id, cashier.row.id)).rejects.toMatchObject({ code: "verification_required", details: { requiredLevel: 1, currentLevel: 0 } });

    const frozen = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    await t.db.updateTable("members").set({ redemptions_frozen_until: new Date(now.getTime() + HOUR) }).where("id", "=", frozen.row.id).execute();
    await expect(tillRedeem(frozen.row.id, cashier.row.id)).rejects.toMatchObject({ code: "redemptions_frozen", status: 403 });

    const waiting = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    await makeHeldRedemption(t, waiting.row.id, { rewardId: "invite" });
    await expect(tillRedeem(waiting.row.id, cashier.row.id)).rejects.toMatchObject({ code: "redemption_already_active", status: 409 });

    const poor = await makeMember(t, { verificationLevel: 1, cerezas: 100 });
    const key = crypto.randomUUID();
    await expect(tillRedeem(poor.row.id, cashier.row.id, { key })).rejects.toMatchObject({ code: "insufficient_cerezas", details: { missing: 50 } });
    expect(await findRedemptionByIdempotencyKey(t.db, key)).toBeNull();

    for (const id of [suspended.row.id, own.row.id, level0.row.id, frozen.row.id]) expect(await balanceOf(id)).toBe(400);
    expect(await balanceOf(member.row.id)).toBe(1200);
    expect(await balanceOf(waiting.row.id)).toBe(250);
    expect(await balanceOf(poor.row.id)).toBe(100);
  });

  it("the same key for another member's redemption is idempotency_key_reused", async () => {
    standAtNoon();
    const cashier = await makeStaff(t, { role: "cashier" });
    const a = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const b = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const key = crypto.randomUUID();
    await tillRedeem(a.row.id, cashier.row.id, { key });
    await expect(tillRedeem(b.row.id, cashier.row.id, { key })).rejects.toMatchObject({ code: "idempotency_key_reused" });
  });
});

describe("0002: the daily cap and one's own account", () => {
  it(`${MEMBER_DAILY_REDEMPTIONS} delivered redemption a day, app and till together; the next waits for local midnight`, async () => {
    expect(MEMBER_DAILY_REDEMPTIONS).toBe(1);
    const now = standAtNoon();
    const today = businessDate(now);
    const cashier = await makeStaff(t, { role: "cashier" });
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 900 });
    expect(await redemptionsOn(t.db, member.row.id, today, "America/Bogota")).toBe(0);

    await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id });
    expect(await redemptionsOn(t.db, member.row.id, today, "America/Bogota")).toBe(1);
    expect(await redemptionsOn(t.db, member.row.id, addDaysToDate(today, -1), "America/Bogota")).toBe(0);

    const refusal = { code: "redemption_daily_limit", status: 429 };
    await expect(tillRedeem(member.row.id, cashier.row.id)).rejects.toMatchObject(refusal);
    const hold = withMemberLock(t.db, member.row.id, (trx, row) => holdRedemption(trx, row, { rewardId: "invite", idempotencyKey: crypto.randomUUID(), now }));
    await expect(hold).rejects.toMatchObject(refusal);
    const error = (await hold.catch((caught: unknown) => caught)) as { retryAfter?: number };
    expect(error.retryAfter).toBe(Math.ceil((endOfBusinessDate(today).getTime() - now.getTime()) / 1000));
    expect(await balanceOf(member.row.id)).toBe(750);

    // tomorrow it opens again
    const tomorrow = new Date(now.getTime() + DAY_MS);
    await tillRedeem(member.row.id, cashier.row.id, { now: tomorrow });
    expect(await balanceOf(member.row.id)).toBe(600);
  });

  it("a hold from the app counts once it is handed over; one that is only waiting or was let go does not", async () => {
    const now = standAtNoon();
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 900 });
    const cashier = await makeStaff(t, { role: "cashier" });
    const released = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    await withMemberLock(t.db, member.row.id, (trx) => releaseRedemption(trx, member.row.id, released.id, now));
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    expect(held.value_cop).toBe(12_500);
    expect(await redemptionsOn(t.db, member.row.id, businessDate(now), "America/Bogota")).toBe(0);
    await withMemberLock(t.db, member.row.id, (trx) => consumeRedemption(trx, member.row.id, held.id, { staffId: cashier.row.id, storeId: "calle-93", now }));
    expect(await redemptionsOn(t.db, member.row.id, businessDate(now), "America/Bogota")).toBe(1);
    await expect(makeHeldRedemption(t, member.row.id, { rewardId: "invite" })).rejects.toMatchObject({ code: "redemption_daily_limit" });
  });

  it("nobody hands over the reward of the account that has their own cedula", async () => {
    standAtNoon();
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const lead = await makeStaff(t, { role: "store_lead", cedula: member.cedula });
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const consume = (staffId: string, staffCedulaHmac: Buffer | null) =>
      withMemberLock(t.db, member.row.id, (trx) => consumeRedemption(trx, member.row.id, held.id, { staffId, storeId: "calle-93", now: t.clock.now(), staffCedulaHmac }));
    await expect(consume(lead.row.id, lead.row.cedula_hmac)).rejects.toMatchObject({ code: "self_redemption_blocked", status: 403 });
    const other = await makeStaff(t, { role: "cashier", cedula: randomCedula() });
    expect(await consume(other.row.id, other.row.cedula_hmac)).toMatchObject({ status: "consumed", consumed_by: other.row.id });
  });
});

describe("0002: voiding a delivered redemption", () => {
  it("who may void, where and until when", async () => {
    const now = standAtNoon();
    const today = businessDate(now);
    const cashier = await makeStaff(t, { role: "cashier" });
    const lead = await makeStaff(t, { role: "store_lead" });
    const leadG = await makeStaff(t, { role: "store_lead", storeIds: ["zona-g"] });
    const adminRow = await makeStaff(t, { role: "admin" });
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 900 });
    const byCashier = await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id });
    const tz = "America/Bogota";
    const nextDay = new Date(now.getTime() + DAY_MS);
    const endOfToday = endOfBusinessDate(today, tz);

    expect(voidWindow(byCashier, { id: cashier.row.id, role: "cashier", storeId: "calle-93" }, tz, now)).toEqual({ allowed: false, until: null });
    expect(voidWindow(byCashier, { id: lead.row.id, role: "store_lead", storeId: "calle-93" }, tz, now)).toEqual({ allowed: true, until: endOfToday });
    expect(voidWindow(byCashier, { id: lead.row.id, role: "store_lead", storeId: "calle-93" }, tz, nextDay)).toEqual({ allowed: false, until: null });
    expect(voidWindow(byCashier, { id: leadG.row.id, role: "store_lead", storeId: "zona-g" }, tz, now)).toEqual({ allowed: false, until: null });
    expect(voidWindow(byCashier, { id: adminRow.row.id, role: "admin", storeId: "calle-93" }, tz, now)).toEqual({ allowed: true, until: endOfToday });
    expect(voidWindow(byCashier, { id: adminRow.row.id, role: "admin", storeId: "calle-93" }, tz, nextDay)).toEqual({ allowed: false, until: null });
    // the panel: any time, any store
    expect(voidWindow(byCashier, { id: adminRow.row.id, role: "admin", storeId: null }, tz, new Date(now.getTime() + 7 * DAY_MS))).toEqual({ allowed: true, until: null });

    // nobody voids their own hand-over at the counter
    const other = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const byLead = await makeCounterRedemption(t, other.row.id, { staffId: lead.row.id });
    expect(voidWindow(byLead, { id: lead.row.id, role: "store_lead", storeId: "calle-93" }, tz, now).allowed).toBe(false);

    // only a delivered one, once
    const waiting = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const held = await makeHeldRedemption(t, waiting.row.id, { rewardId: "invite" });
    expect(voidWindow(held, { id: adminRow.row.id, role: "admin", storeId: null }, tz, now).allowed).toBe(false);
    expect(voidWindow({ ...byCashier, voided_at: now }, { id: adminRow.row.id, role: "admin", storeId: null }, tz, now).allowed).toBe(false);
  });

  it("gives the cerezas back at the store of the hand-over, says who and why, once; the day's allowance stays used", async () => {
    const now = standAtNoon();
    const cashier = await makeStaff(t, { role: "cashier" });
    const lead = await makeStaff(t, { role: "store_lead" });
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 400 });
    const delivered = await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id, rewardId: "cappuccino" });
    expect(await balanceOf(member.row.id)).toBe(100);

    const doVoid = (row: typeof delivered, reason: "wrong_member" | "other", note: string | null = null, who = member.row.id) =>
      withMemberLock(t.db, who, (trx, locked) => voidRedemption(trx, locked, row, { staffId: lead.row.id, reason, note, now }));

    await expect(doVoid(delivered, "other")).rejects.toMatchObject({ code: "reason_required", status: 422 });
    const voided = await doVoid(delivered, "other", "  Se equivocó de cliente  ");
    expect(voided).toMatchObject({ status: "consumed", voided_by: lead.row.id, void_reason: "other", void_note: "Se equivocó de cliente" });
    expect(voided.voided_at?.getTime()).toBe(now.getTime());
    expect(toRedemptionView(voided).voidedAt).toBe(now.toISOString());
    expect(await balanceOf(member.row.id)).toBe(400);
    const back = await t.db.selectFrom("cereza_ledger").selectAll().where("redemption_id", "=", delivered.id).where("kind", "=", "redemption_release").execute();
    expect(back.map((row) => [row.delta, row.store_id, row.actor_id])).toEqual([[300, "calle-93", lead.row.id]]);

    await expect(doVoid(delivered, "wrong_member")).rejects.toMatchObject({ code: "already_voided", status: 409 });
    expect(await balanceOf(member.row.id)).toBe(400);

    // the day's allowance does not come back
    expect(await redemptionsOn(t.db, member.row.id, businessDate(now), "America/Bogota")).toBe(1);
    await expect(tillRedeem(member.row.id, cashier.row.id)).rejects.toMatchObject({ code: "redemption_daily_limit" });

    // somebody else's, or one never delivered, is not found
    const stranger = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    await expect(doVoid(delivered, "wrong_member", null, stranger.row.id)).rejects.toMatchObject({ code: "not_found" });
    const held = await makeHeldRedemption(t, stranger.row.id, { rewardId: "invite" });
    await expect(doVoid(held, "wrong_member", null, stranger.row.id)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("0002: finding a member by name or by email", () => {
  it("nameWords splits on everything that is not a letter or a digit", () => {
    expect(nameWords("  Gómez,  lau%ra_ Ana-María O'Brien ")).toEqual(["Gómez", "lau", "ra", "Ana", "María", "O", "Brien"]);
    expect(nameWords("%_ -")).toEqual([]);
  });

  it("word prefix or contains, accent- and case-insensitive, live accounts only, in name order", async () => {
    const xq = await makeMember(t, { name: "Xiomara Quintero-Núñez" });
    const xb = await makeMember(t, { name: "Xiomara Quimbaya" });
    const am = await makeMember(t, { name: "Ana-María Zabaleta" });
    const gone = await makeMember(t, { name: "Xiomara Quintana" });
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now() }).where("id", "=", gone.row.id).execute();

    const ids = async (typed: string, mode: "word_prefix" | "contains" = "word_prefix", limit = 6) =>
      (await searchMembersByName(t.db, nameWords(typed), mode, limit)).map((row) => row.id);
    expect(await ids("quint XIO")).toEqual([xq.row.id]);
    expect(await ids("NUNEZ")).toEqual([xq.row.id]);
    expect(await ids("zabaleta maria")).toEqual([am.row.id]);
    expect(await ids("xiomara")).toEqual([xb.row.id, xq.row.id]);
    expect(await ids("xiomara", "word_prefix", 1)).toEqual([xb.row.id]);
    expect(await ids("iomara")).toEqual([]);
    expect(await ids("iomara", "contains")).toEqual([xb.row.id, xq.row.id]);
    // a wildcard is not a wildcard: it never reaches the LIKE
    expect(await searchMembersByName(t.db, ["%"], "contains", 6)).toEqual([]);
    expect(await searchMembersByName(t.db, ["_iom"], "word_prefix", 6)).toEqual([]);
    expect(await searchMembersByName(t.db, [], "contains", 6)).toEqual([]);
  });

  it("by the exact email of a live contact of a live account", async () => {
    const member = await makeMember(t, { name: "Correo Exacto" });
    const contact = await makeContact(t, member.row.id, { kind: "email", value: "correo.exacto@example.test" });
    expect(contact).toMatchObject({ kind: "email", value: "correo.exacto@example.test", removed_at: null });
    expect((await findMembersByEmail(t.db, "  CORREO.Exacto@example.test ", 6)).map((row) => row.id)).toEqual([member.row.id]);
    expect(await findMembersByEmail(t.db, "correo.exact@example.test", 6)).toEqual([]);
    await t.db.updateTable("member_contacts").set({ removed_at: t.clock.now() }).where("id", "=", contact.id).execute();
    expect(await findMembersByEmail(t.db, "correo.exacto@example.test", 6)).toEqual([]);
  });
});

describe("0002: the analytics helpers", () => {
  it("resolveRange: thirty days ending today by default, the previous period, and what it refuses", () => {
    const now = standAtNoon();
    const today = businessDate(now);
    expect(resolveRange({}, now, 30)).toEqual({
      from: addDaysToDate(today, -29),
      to: today,
      storeId: null,
      days: 30,
      previous: { from: addDaysToDate(today, -59), to: addDaysToDate(today, -30) },
      today,
    });
    // a future `to` is today
    expect(resolveRange({ from: addDaysToDate(today, -6), to: addDaysToDate(today, 40), storeId: "calle-93" }, now, 30)).toMatchObject({
      from: addDaysToDate(today, -6),
      to: today,
      storeId: "calle-93",
      days: 7,
      previous: { from: addDaysToDate(today, -13), to: addDaysToDate(today, -7) },
    });
    expect(resolveRange({ from: addDaysToDate(today, -365) }, now, 30).days).toBe(366);
    const refused = (query: Record<string, string>) => {
      try {
        resolveRange(query, now, 30);
      } catch (error) {
        return (error as { fields?: Record<string, string> }).fields;
      }
      return "accepted";
    };
    expect(refused({ from: "2026-02-30" })).toEqual({ from: "invalid" });
    expect(refused({ to: "30/11/2026" })).toEqual({ to: "invalid" });
    expect(refused({ storeId: "Calle 93" })).toEqual({ storeId: "invalid" });
    expect(refused({ from: addDaysToDate(today, -366) })).toEqual({ from: "out_of_range" });
    expect(refused({ from: addDaysToDate(today, -1), to: addDaysToDate(today, -2) })).toEqual({ from: "out_of_range" });
  });

  it("ratio: nested, with the first reason that keeps it from being printed", () => {
    expect(ratio(0, 0, { minBase: 20, days: 100 })).toEqual({ numerator: 0, denominator: 0, value: null, sufficient: false, reason: "no_data" });
    expect(ratio(3, 25, { minBase: 20, minDays: 30, days: 10 })).toMatchObject({ value: null, reason: "short_history" });
    expect(ratio(3, 10, { minBase: 20, days: 100 })).toMatchObject({ value: null, sufficient: false, reason: "small_base" });
    expect(ratio(5, 25, { minBase: 20, minDays: 30, days: 30 })).toEqual({ numerator: 5, denominator: 25, value: 0.2, sufficient: true, reason: null });
    expect(() => ratio(11, 10, { days: 1 })).toThrow(/subset/);
    expect(() => ratio(-1, 10, { days: 1 })).toThrow();
    expect(daysSinceStart(null, "2026-12-01")).toBe(0);
    expect(daysSinceStart("2026-11-30", "2026-11-30")).toBe(1);
    expect(daysSinceStart("2026-11-30", "2026-12-29")).toBe(30);
    expect(daysSinceStart("2026-12-02", "2026-12-01")).toBe(0);
  });

  it("programStart is the Bogotá date of the first non-test sign-up", async () => {
    const expected = await sql<{ d: string }>`SELECT timezone('America/Bogota', min(created_at))::date AS d FROM members WHERE is_test = false`.execute(t.db);
    expect(await programStart(t.db)).toBe(expected.rows[0]?.d);
    expect(await programStart(t.db)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("withAnalyticsSnapshot: one repeatable-read, read-only transaction with a statement timeout, and how long it took", async () => {
    const { result, tookMs } = await withAnalyticsSnapshot(t.db, async (trx) => {
      const isolation = await sql<{ v: string }>`SHOW transaction_isolation`.execute(trx);
      const readOnly = await sql<{ v: string }>`SHOW transaction_read_only`.execute(trx);
      const timeout = await sql<{ v: string }>`SHOW statement_timeout`.execute(trx);
      return [isolation.rows[0], readOnly.rows[0], timeout.rows[0]].map((row) => Object.values(row ?? {})[0]);
    });
    expect(result).toEqual(["repeatable read", "on", "5s"]);
    expect(Number.isInteger(tookMs) && tookMs >= 0).toBe(true);
    await expect(withAnalyticsSnapshot(t.db, (trx) => trx.updateTable("stores").set({ sort_order: 1 }).where("id", "=", "nowhere").execute())).rejects.toMatchObject({
      code: "25006",
    });
  });
});

/** A small deterministic generator, so a failure can be replayed. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("0002: demographics are never shown in a group of fewer than five", () => {
  const gender = (woman: number, man: number, nonBinary: number, other: number): Record<Gender, number> => ({ woman, man, non_binary: nonBinary, other });

  it("shows every answer and 'none' when every group is 0 or 5 and more", () => {
    expect(suppressGender(gender(20, 15, 0, 0), 50)).toEqual({
      of: 50,
      respondents: 35,
      sufficient: true,
      percentages: true,
      folded: false,
      cells: [
        { key: "woman", count: 20 },
        { key: "man", count: 15 },
        { key: "non_binary", count: 0 },
        { key: "other", count: 0 },
        { key: "none", count: 15 },
      ],
    });
  });

  it("merges a small non-binary or other into one 'other', and folds what is still small into 'none'", () => {
    const merged = suppressGender(gender(20, 15, 2, 4), 50);
    expect(merged.cells).toEqual([
      { key: "woman", count: 20 },
      { key: "man", count: 15 },
      { key: "other", count: 6 },
      { key: "none", count: 9 },
    ]);
    expect(merged).toMatchObject({ respondents: 41, folded: false });
    const folded = suppressGender(gender(20, 15, 0, 3), 50);
    expect(folded).toMatchObject({ respondents: 35, folded: true, sufficient: true });
    expect(folded.cells).toEqual([
      { key: "woman", count: 20 },
      { key: "man", count: 15 },
      { key: "other", count: 0 },
      { key: "none", count: 15 },
    ]);
    // the size of a folded group cannot be read back: 1 and 3 give the same bytes
    expect(JSON.stringify(suppressGender(gender(20, 15, 0, 1), 50))).toBe(JSON.stringify(suppressGender(gender(20, 15, 0, 3), 50)));
  });

  it("a main group of 1 to 4 hides the whole breakdown, the same for 1, 2, 3 and 4", () => {
    const hidden = [1, 2, 3, 4].map((k) => JSON.stringify(suppressGender(gender(k, 20 - k, 0, 0), 40)));
    expect(new Set(hidden).size).toBe(1);
    expect(JSON.parse(hidden[0] ?? "{}")).toEqual({ of: 40, respondents: 20, sufficient: false, percentages: false, folded: false, cells: [] });
    // and a 'none' of 1 to 4 too, so no cell is ever 1 to 4
    expect(suppressGender(gender(20, 15, 0, 0), 37)).toMatchObject({ sufficient: false, cells: [] });
  });

  it(`percentages from ${PERCENT_MIN_RESPONDENTS} respondents`, () => {
    expect(suppressGender(gender(15, 14, 0, 0), 40).percentages).toBe(false);
    expect(suppressGender(gender(15, 15, 0, 0), 40).percentages).toBe(true);
  });

  it("over 500 generated distributions: no cell from 1 to 4, and what is shown adds up to `of`", () => {
    const random = seededRandom(20261130);
    const pick = (max: number) => Math.floor(random() * (max + 1));
    for (let run = 0; run < 500; run += 1) {
      const counts = gender(pick(12), pick(12), pick(7), pick(7));
      const of = counts.woman + counts.man + counts.non_binary + counts.other + pick(12);
      const answer = suppressGender(counts, of);
      for (const cell of answer.cells) expect(cell.count < 1 || cell.count > 4, JSON.stringify({ counts, of, answer })).toBe(true);
      // `respondents` is an honest total and may be 1 to 4 when the breakdown is hidden (it then says nothing about which answer)
      if (answer.respondents >= 1 && answer.respondents <= 4) expect(answer.sufficient).toBe(false);
      if (answer.sufficient) {
        expect(answer.cells.reduce((sum, cell) => sum + cell.count, 0)).toBe(of);
        expect(answer.cells.find((cell) => cell.key === "none")?.count).toBe(of - answer.respondents);
      } else {
        expect(answer.cells).toEqual([]);
      }

      const years = Array.from({ length: 1 + pick(5) }, () => ({ year: 2026 - 18 - pick(60), members: pick(9) }));
      const answered = years.reduce((sum, row) => sum + row.members, 0);
      const ages = suppressAge(years, answered + pick(12), 2026);
      for (const cell of ages.cells) expect(cell.count < 1 || cell.count > 4, JSON.stringify({ years, ages })).toBe(true);
      if (ages.sufficient) expect(ages.cells.reduce((sum, cell) => sum + cell.count, 0)).toBe(ages.of);
    }
    expect(GENDERS).toEqual(["woman", "man", "non_binary", "other"]);
  });

  it("age: six bands, three when one is small, nothing when one of those is small", () => {
    const at = (age: number, members: number) => ({ year: 2026 - age, members });
    const fine = suppressAge([at(20, 5), at(30, 6), at(40, 7), at(50, 8), at(60, 9), at(70, 10)], 60, 2026);
    expect(fine).toMatchObject({ granularity: "fine", sufficient: true, respondents: 45, percentages: true, folded: false });
    expect(fine.cells.map((cell) => [cell.key, cell.count])).toEqual([
      ["18-24", 5],
      ["25-34", 6],
      ["35-44", 7],
      ["45-54", 8],
      ["55-64", 9],
      ["65+", 10],
      ["none", 15],
    ]);
    const wide = suppressAge([at(20, 3), at(30, 6), at(40, 7), at(60, 9)], 30, 2026);
    expect(wide).toMatchObject({ granularity: "wide", sufficient: true, respondents: 25 });
    expect(wide.cells.map((cell) => [cell.key, cell.count])).toEqual([
      ["18-34", 9],
      ["35-54", 7],
      ["55+", 9],
      ["none", 5],
    ]);
    expect(suppressAge([at(20, 3), at(40, 7)], 20, 2026)).toMatchObject({ granularity: "wide", sufficient: false, cells: [], respondents: 10 });
  });
});

describe("0002: the optional details on the member's own view", () => {
  it("profileDetails always travels; the demographics consent lives there and never in `consents`", async () => {
    const member = await makeMember(t);
    const flags = await t.ctx.flags.all();
    const before = await buildMemberView(t.db, member.row.id, { now: t.clock.now(), flags });
    expect(before.profileDetails).toEqual({ gender: null, birthYear: null, askedAt: null, consent: { granted: false, at: null, policyVersion: null } });

    const askedAt = t.clock.now();
    await t.db.updateTable("members").set({ gender: "non_binary", birth_year: 1994, demographics_asked_at: askedAt }).where("id", "=", member.row.id).execute();
    await grantConsent(t, member.row.id, "demographics", true, { source: "settings" });
    const after = await buildMemberView(t.db, member.row.id, { now: t.clock.now(), flags });
    expect(after.profileDetails).toMatchObject({ gender: "non_binary", birthYear: 1994, askedAt: askedAt.toISOString(), consent: { granted: true, policyVersion: "test-1" } });
    expect(Object.keys(after.consents)).not.toContain("demographics");
  });

  it("the nudge: flag on, never asked, and a purchase or a day since sign-up", async () => {
    expect(FLAG_DEFAULTS.profile_details).toBe(true);
    const flags = { ...(await t.ctx.flags.all()), profile_details: true };
    const member = await makeMember(t);
    const nudges = async (now: Date, flagsNow = flags) => (await buildMemberView(t.db, member.row.id, { now, flags: flagsNow })).nudges;
    expect(await nudges(t.clock.now())).not.toContain("profile_details");
    const tomorrow = new Date(t.clock.now().getTime() + DAY_MS + MINUTE);
    expect(await nudges(tomorrow)).toContain("profile_details");
    expect(await nudges(tomorrow, { ...flags, profile_details: false })).not.toContain("profile_details");

    const buyer = await makeMember(t);
    await makePurchase(t, buyer.row.id);
    expect((await buildMemberView(t.db, buyer.row.id, { now: t.clock.now(), flags })).nudges).toContain("profile_details");

    await t.db.updateTable("members").set({ demographics_asked_at: t.clock.now() }).where("id", "=", member.row.id).execute();
    expect(await nudges(tomorrow)).not.toContain("profile_details");
  });
});

describe("0002: the factories of this round", () => {
  it("a candidate and a presence reference the counter accepts", async () => {
    const member = await makeMember(t);
    const cashier = await makeStaff(t, { role: "cashier" });
    const holder = { staffId: cashier.row.id, storeId: "calle-93" };
    expect(t.ctx.tokens.verifyCandidateRef(makeCandidateRef(t, { memberId: member.row.id, staffId: cashier.row.id, by: "email" }), holder, t.clock.now())).toEqual({
      memberId: member.row.id,
      by: "email",
    });
    const proof = Buffer.alloc(16, 9);
    expect(t.ctx.tokens.readPresenceRef(makePresenceRef(t, { memberId: member.row.id, staffId: cashier.row.id, proof }), holder)).toMatchObject({
      memberId: member.row.id,
      proof,
      via: "scan",
      input: "camera",
    });
    const phone = await makeContact(t, member.row.id, { kind: "phone" });
    expect(phone.value).toMatch(/^\+57300\d{7}$/);
  });
});

describe("0002: what a reward is worth (last: it writes a new price)", () => {
  it("the seed is in force and provisional; the exposure takes the best pesos per cereza", async () => {
    const values = await currentRewardValues(t.db);
    expect([...values.keys()].sort()).toEqual(["bagPaz", "cappuccino", "invite", "welcome"]);
    expect(values.get("cappuccino")).toMatchObject({ menuPriceCop: 12_500, costCop: null, setBy: null });
    expect(values.get("bagPaz")).toMatchObject({ menuPriceCop: 44_100, costCop: null, setBy: null });

    const seed = exposureOf(1000, values, { valueCop: 0, cerezas: 0, redemptions: 0 });
    expect(seed).toMatchObject({
      cerezasOutstanding: 1000,
      referenceRewardId: "invite",
      costCopPerCereza: null,
      maxAtMenuCop: 83_333,
      maxAtCostCop: null,
      observedMenuCopPerCereza: null,
      provisional: true,
    });
    expect(seed.menuCopPerCereza).toBeCloseTo(12_500 / 150, 6);

    const confirmed = new Map([
      ["cappuccino", { menuPriceCop: 12_500, costCop: 4_000, setBy: "admin" }],
      ["invite", { menuPriceCop: 12_500, costCop: 4_000, setBy: "admin" }],
      ["bagPaz", { menuPriceCop: 44_100, costCop: 20_000, setBy: "admin" }],
    ] as const);
    const costed = exposureOf(1000, confirmed, { valueCop: 30 * 12_500, cerezas: 30 * 300, redemptions: 30 });
    expect(costed).toMatchObject({ provisional: false, maxAtCostCop: 26_667, referenceRewardId: "invite" });
    expect(costed.costCopPerCereza).toBeCloseTo(4_000 / 150, 6);
    expect(costed.observedMenuCopPerCereza).toBeCloseTo(12_500 / 300, 6);
    expect(exposureOf(1000, confirmed, { valueCop: 29 * 12_500, cerezas: 29 * 300, redemptions: 29 }).observedMenuCopPerCereza).toBeNull();
    // a reward without a value: provisional, and no cost figure
    const missing = new Map([...confirmed].filter(([id]) => id !== "bagPaz"));
    expect(exposureOf(1000, missing, { valueCop: 0, cerezas: 0, redemptions: 0 })).toMatchObject({ provisional: true, costCopPerCereza: null });
  });

  it("a redemption keeps the value in force when its cerezas left, whatever the price does later", async () => {
    standAtNoon();
    const adminRow = await makeStaff(t, { role: "admin" });
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 600 });
    const before = await makeCounterRedemption(t, member.row.id, { rewardId: "cappuccino" });
    await t.db.insertInto("reward_values").values({ reward_id: "cappuccino", menu_price_cop: 13_500, cost_cop: 4_200, set_by: adminRow.row.id }).execute();
    const other = await makeMember(t, { verificationLevel: 1, cerezas: 600 });
    const after = await makeCounterRedemption(t, other.row.id, { rewardId: "cappuccino" });
    expect([before.value_cop, before.cost_cop]).toEqual([12_500, null]);
    expect([after.value_cop, after.cost_cop]).toEqual([13_500, 4_200]);
    expect((await t.db.selectFrom("redemptions").select("value_cop").where("id", "=", before.id).executeTakeFirstOrThrow()).value_cop).toBe(12_500);
  });
});
