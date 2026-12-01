import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { LedgerEntryView, PurchaseResponse, RegisterPurchaseResponse } from "@/src/contract/api";
import { STAMP_BONUS } from "@/src/data/rules";

import { createTestApp, type TestApp } from "./helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, memberClient, randomCedula, randomReceipt, setFlag } from "./helpers/factories";
import { again, DAY, memberRow, refFor, register, standAtNoon, till, type Till } from "./counter/helpers";

/**
 * The money findings of the 30-Nov security review (analisis/mvp-brujula/informes/
 * revision-seguridad-dinero-30nov.md), each as the reviewer's probe turned into a test:
 *   B1  a reversal that comes up short leaves a debt; later credits pay it; the receipt is burnt
 *   S1  a void after a clamped reversal pays the debt instead of minting cerezas
 *   B2  one Odoo order, one spelling (5-3-4, zero padded); anything else is refused
 *   S2  a cedula typed as the receipt is refused and stored nowhere
 *   S7  grain behind `grain_at_counter`
 *   N2  no redemption at a store that is not in the pilot
 * and S3 of the browser review: a place stamp moves to the purchase that still earns it.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
});

afterAll(() => t.close());

const qr = (memberId: string) => t.ctx.tokens.issueCounterToken(memberId, t.clock.now()).token;

async function presence(who: Till, memberId: string): Promise<string> {
  const res = await who.client.post<{ presenceRef?: string }>("/counter/members/resolve", { token: qr(memberId), purpose: "redeem" });
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.body.presenceRef ?? "";
}

async function books(memberId: string): Promise<{ cerezas: number; debt: number; ledger: number; debtLedger: number }> {
  const member = await t.db.selectFrom("members").selectAll().where("id", "=", memberId).executeTakeFirstOrThrow();
  const sums = await t.db
    .selectFrom("cereza_ledger")
    .select((eb) => [eb.fn.sum<string>("delta").as("delta"), eb.fn.sum<string>("debt_delta" as never).as("debt")])
    .where("member_id", "=", memberId)
    .executeTakeFirstOrThrow();
  return {
    cerezas: member.cerezas,
    debt: (member as unknown as { debt: number }).debt,
    ledger: Number(sums.delta ?? 0),
    debtLedger: Number(sums.debt ?? 0),
  };
}

function reverse(who: Till, purchaseId: string, reason = "wrong_member") {
  return who.client.post<PurchaseResponse>(`/counter/purchases/${purchaseId}/reverse`, { reason });
}

describe("B1: a reversal that comes up short", () => {
  it("a cashier may not reverse into a shortfall; a lead may, the shortfall becomes debt and the receipt is burnt", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 0, name: "Prueba Deuda" });
    const cashier = await till(t, "cashier");
    const lead = await till(t, "store_lead");
    const receipt = randomReceipt();

    const reg = await register(t, cashier, member.row.id, { receiptRef: receipt, amountCop: 300_000 });
    expect(reg.status, JSON.stringify(reg.error)).toBe(201);
    expect((await books(member.row.id)).cerezas).toBe(300 + STAMP_BONUS);

    const red = await cashier.client.post("/counter/redemptions", { presenceRef: await presence(cashier, member.row.id), rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(red.status, JSON.stringify(red.error)).toBe(201);
    expect((await books(member.row.id)).cerezas).toBe(STAMP_BONUS);

    // the cashier's reversal would come up short: refused, nothing moves
    const byCashier = await reverse(cashier, reg.body.purchase.id);
    expect(byCashier.status).toBe(403);
    expect(byCashier.error).toMatchObject({ code: "forbidden", details: { reason: "reversal_shortfall" } });
    expect((await t.db.selectFrom("purchases").select("status").where("id", "=", reg.body.purchase.id).executeTakeFirstOrThrow()).status).toBe("posted");

    // the lead's goes through: 20 taken, 300 owed
    const byLead = await reverse(lead, reg.body.purchase.id);
    expect(byLead.status, JSON.stringify(byLead.error)).toBe(200);
    expect(byLead.body.purchase.reversal).toMatchObject({ cerezasReversed: STAMP_BONUS, shortfall: 300 });
    expect(await books(member.row.id)).toEqual({ cerezas: 0, debt: 300, ledger: 0, debtLedger: 300 });

    // the same receipt never earns again, for this member or anybody else
    const again1 = await register(t, cashier, member.row.id, { receiptRef: receipt, amountCop: 300_000 });
    expect(again1.status).toBe(409);
    expect(again1.error?.code).toBe("receipt_already_registered");
    const other = await makeMember(t, { cerezas: 0 });
    const again2 = await register(t, cashier, other.row.id, { receiptRef: receipt, amountCop: 300_000 });
    expect(again2.status).toBe(409);
    expect(await books(member.row.id)).toMatchObject({ cerezas: 0, debt: 300 });

    // a later purchase (50, and the house's stamp again: 20) pays the debt first, in rows the member can read
    const next = await register(t, cashier, member.row.id, { amountCop: 50_000 });
    expect(next.status, JSON.stringify(next.error)).toBe(201);
    expect(next.body.earned.total).toBe(50 + STAMP_BONUS);
    expect(await books(member.row.id)).toEqual({ cerezas: 0, debt: 230, ledger: 0, debtLedger: 230 });
    const phone = await memberClient(t, member.row.id);
    const ledger = await phone.get<{ items: (LedgerEntryView & { debtDelta?: number; debtAfter?: number })[] }>("/me/ledger");
    expect(ledger.status).toBe(200);
    const repayments = ledger.body.items.filter((entry) => entry.kind === ("debt_repayment" as never));
    expect(repayments.map((entry) => entry.delta).sort()).toEqual([-20, -50]);
    expect(repayments.every((entry) => entry.balanceAfter === 0 && entry.debtDelta === entry.delta)).toBe(true);
    expect(Math.min(...repayments.map((entry) => entry.debtAfter ?? -1))).toBe(230);
    const owed = ledger.body.items.find((entry) => entry.kind === "reversal");
    expect(owed).toMatchObject({ delta: -STAMP_BONUS, debtDelta: 300, debtAfter: 300 });
    // the member sees the debt; the counter sees it too
    const me = await phone.get<{ member: { debt?: number } }>("/me");
    expect(me.body.member.debt).toBe(230);
    t.clock.reset();
  });

  it("the probe: reverse, re-register, redeem again the next day no longer makes cerezas from one receipt", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 0, name: "Prueba Repost" });
    const cashier = await till(t, "cashier");
    const lead = await till(t, "store_lead");
    const receipt = randomReceipt();
    const reg = await register(t, cashier, member.row.id, { receiptRef: receipt, amountCop: 300_000 });
    await cashier.client.post("/counter/redemptions", { presenceRef: await presence(cashier, member.row.id), rewardId: "cappuccino" }, { idempotencyKey: true });
    expect((await reverse(lead, reg.body.purchase.id)).status).toBe(200);
    expect((await register(t, cashier, member.row.id, { receiptRef: receipt, amountCop: 300_000 })).status).toBe(409);

    t.clock.advance(DAY);
    const c2 = await again(t, cashier);
    const red2 = await c2.client.post("/counter/redemptions", { presenceRef: await presence(c2, member.row.id), rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(red2.status).toBe(409);
    expect(red2.error?.code).toBe("insufficient_cerezas");
    t.clock.reset();
  });
});

describe("S1: a void after a clamped reversal", () => {
  it("the cerezas the void gives back pay the debt; nothing is minted", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 0, name: "Prueba Clamp" });
    const cashier = await till(t, "cashier");
    const lead = await till(t, "store_lead");
    const reg = await register(t, cashier, member.row.id, { amountCop: 300_000 });
    const red = await cashier.client.post<{ redemption: { id: string } }>(
      "/counter/redemptions",
      { presenceRef: await presence(cashier, member.row.id), rewardId: "cappuccino" },
      { idempotencyKey: true },
    );
    expect(red.status).toBe(201);
    expect((await reverse(lead, reg.body.purchase.id)).status).toBe(200);
    expect(await books(member.row.id)).toMatchObject({ cerezas: 0, debt: 300 });

    const voided = await lead.client.post(`/counter/redemptions/${red.body.redemption.id}/void`, { reason: "not_delivered" });
    expect(voided.status, JSON.stringify(voided.error)).toBe(200);
    expect(await books(member.row.id)).toEqual({ cerezas: 0, debt: 0, ledger: 0, debtLedger: 0 });

    t.clock.advance(DAY);
    const c2 = await again(t, cashier);
    const red2 = await c2.client.post("/counter/redemptions", { presenceRef: await presence(c2, member.row.id), rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(red2.status).toBe(409);
    expect(red2.error?.code).toBe("insufficient_cerezas");
    t.clock.reset();
  });
});

describe("B2: one Odoo order, one spelling", () => {
  it("padding and the word Orden do not make a second receipt; a wrong segment length is refused", async () => {
    standAtNoon(t);
    const a = await makeMember(t, { cerezas: 0, name: "Ana Uno" });
    const b = await makeMember(t, { cerezas: 0, name: "Beto Dos" });
    const cashier = await till(t, "cashier");
    const session = 10_000 + Math.floor(Math.random() * 80_000);
    const padded = `Orden ${String(session).padStart(5, "0")}-033-0118`;
    const r1 = await register(t, cashier, a.row.id, { receiptRef: padded });
    expect(r1.status, JSON.stringify(r1.error)).toBe(201);
    expect(r1.body.purchase.receiptRef).toBe(`${String(session).padStart(5, "0")}0330118`);

    const r2 = await register(t, cashier, b.row.id, { receiptRef: `${session}-33-118` });
    expect(r2.status).toBe(409);
    expect(r2.error?.code).toBe("receipt_already_registered");
    const r3 = await register(t, cashier, b.row.id, { receiptRef: `${session} 033 0118` });
    expect(r3.status).toBe(409);

    for (const typed of [`${session}-0033-00118`, `${session}0330118`, "0367250330118", "367-33", "Orden", `${session}-033-0118-1`, "123456-033-0118"]) {
      const res = await register(t, cashier, b.row.id, { receiptRef: typed });
      expect(res.status, typed).toBe(422);
      expect(res.error, typed).toMatchObject({ code: "receipt_format_invalid", fields: { receiptRef: "invalid" } });
    }
    t.clock.reset();
  });

  it("short sessions are padded: 367-33-118 is 00367-033-0118", async () => {
    standAtNoon(t);
    const a = await makeMember(t, { cerezas: 0 });
    const b = await makeMember(t, { cerezas: 0 });
    const cashier = await till(t, "cashier", { storeId: "zona-g" });
    const seq = String(1000 + Math.floor(Math.random() * 8999));
    const r1 = await register(t, cashier, a.row.id, { receiptRef: `00367-033-${seq}` });
    expect(r1.status, JSON.stringify(r1.error)).toBe(201);
    expect(r1.body.purchase.receiptRef).toBe(`00367033${seq}`);
    const r2 = await register(t, cashier, b.row.id, { receiptRef: `367-33-${seq}` });
    expect(r2.status).toBe(409);
    t.clock.reset();
  });
});

describe("S2: a cedula typed in the receipt box", () => {
  it("is refused with 422 and lands nowhere: not in purchases, not in the audit log", async () => {
    standAtNoon(t);
    const cedula = randomCedula();
    const member = await makeMember(t, { cerezas: 0, cedula, name: "Cedula Recibo" });
    const cashier = await till(t, "cashier");
    // the ten digits typed as an order reference, in the 5-3-4 shape and the 5-3-2 shape
    for (const typed of [`${cedula.slice(0, 5)}-${cedula.slice(5, 8)}-${cedula.slice(8)}`, `00${cedula.slice(0, 3)}-${cedula.slice(3, 6)}-${cedula.slice(6)}`]) {
      const res = await register(t, cashier, member.row.id, { receiptRef: typed, amountCop: 20_000 });
      expect(res.status, typed).toBe(422);
      expect(res.error, typed).toMatchObject({ code: "receipt_format_invalid", fields: { receiptRef: "cedula" } });
    }
    const stored = await t.db.selectFrom("purchases").select(["receipt_ref", "receipt_raw"]).where("member_id", "=", member.row.id).execute();
    expect(stored).toEqual([]);
    expect(JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute())).not.toContain(cedula.slice(3));
    t.clock.reset();
  });
});

describe("S7: grain at the counter is behind a flag", () => {
  it("off (the default): a non-zero grainAmountCop is 422; on: it earns double", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { cerezas: 0 });
    const cashier = await till(t, "cashier");
    const off = await register(t, cashier, member.row.id, { amountCop: 44_100, grainAmountCop: 44_100 });
    expect(off.status).toBe(422);
    expect(off.error).toMatchObject({ code: "grain_exceeds_total", fields: { grainAmountCop: "unavailable" }, details: { flag: "grain_at_counter" } });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(0);
    // zero is what the page sends: still fine
    expect((await register(t, cashier, member.row.id, { amountCop: 10_000, grainAmountCop: 0 })).status).toBe(201);

    await setFlag(t, "grain_at_counter" as never, true);
    const on = await register(t, cashier, member.row.id, { amountCop: 44_100, grainAmountCop: 44_100 });
    expect(on.status, JSON.stringify(on.error)).toBe(201);
    expect((on.body as RegisterPurchaseResponse).earned).toMatchObject({ base: 44, grainBonus: 44 });
    await setFlag(t, "grain_at_counter" as never, false);
    t.clock.reset();
  });
});

describe("N2: redemptions at a store that is not in the pilot", () => {
  it("are refused like purchases, at the till and when handing over a hold", async () => {
    standAtNoon(t);
    await t.db.updateTable("stores").set({ pilot: false, active: true }).where("id", "=", "usaquen").execute();
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 500 });
    const cashier = await till(t, "cashier", { storeId: "usaquen" });
    const res = await cashier.client.post("/counter/redemptions", { presenceRef: await presence(cashier, member.row.id), rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("store_not_pilot");

    const held = await makeHeldRedemption(t, member.row.id);
    const consume = await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, cashier, member.row.id), redemptionId: held.id });
    expect(consume.status).toBe(403);
    expect(consume.error?.code).toBe("store_not_pilot");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(500 - 150);
    t.clock.reset();
  });
});

describe("S3 (browser review): reversing a purchase keeps a place stamp another purchase still earns", () => {
  it("the stamp moves to the standing purchase and its 20 cerezas stay; reversing that one too takes them", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { cerezas: 0 });
    const cashier = await till(t, "cashier");
    const lead = await till(t, "store_lead");
    const first = await register(t, cashier, member.row.id, { amountCop: 30_000 });
    const second = await register(t, cashier, member.row.id, { amountCop: 20_000 });
    expect(first.body.earned.stampBonus).toBe(STAMP_BONUS);
    expect(second.body.earned.stampBonus).toBe(0);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(30 + 20 + STAMP_BONUS);

    const undo = await reverse(lead, first.body.purchase.id, "wrong_amount");
    expect(undo.status, JSON.stringify(undo.error)).toBe(200);
    expect(undo.body.purchase.reversal).toMatchObject({ cerezasReversed: 30, shortfall: 0 });
    const live = await t.db.selectFrom("stamps").selectAll().where("member_id", "=", member.row.id).where("revoked_at", "is", null).where("stamp_key", "=", "place:calle-93").execute();
    expect(live).toHaveLength(1);
    expect(live[0]?.purchase_id).toBe(second.body.purchase.id);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(20 + STAMP_BONUS);

    const undo2 = await reverse(lead, second.body.purchase.id, "wrong_amount");
    expect(undo2.status).toBe(200);
    expect(undo2.body.purchase.reversal).toMatchObject({ cerezasReversed: 20 + STAMP_BONUS, shortfall: 0 });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(0);
    const left = await t.db.selectFrom("stamps").select("id").where("member_id", "=", member.row.id).where("revoked_at", "is", null).where("stamp_key", "=", "place:calle-93").execute();
    expect(left).toHaveLength(0);
    t.clock.reset();
  });
});
