import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PurchaseResponse } from "@/src/contract/api";
import { CASHIER_REVERSAL_MINUTES, STAMP_BONUS, WELCOME_BONUS } from "@/src/data/rules";

import { endOfBusinessDate } from "../../src/lib/time";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, randomReceipt } from "../helpers/factories";
import { again, auditText, audits, DAY, memberRow, MINUTE, refFor, register, standAtNoon, till, type Till } from "./helpers";

/** `POST /counter/purchases/:id/reverse`: who may undo what, until when, and what it takes back. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  standAtNoon(t);
});

afterAll(() => t.close());

function reverse(who: Till, purchaseId: string, body: Record<string, unknown> = { reason: "wrong_amount" }) {
  return who.client.post<PurchaseResponse>(`/counter/purchases/${purchaseId}/reverse`, body);
}

describe("reversing a purchase", () => {
  it("takes back the cerezas and the stamp, frees the receipt and says who did it and why", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const receiptRef = randomReceipt();
    const posted = await register(t, cashier, member.row.id, { receiptRef });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 50 + STAMP_BONUS);

    const res = await reverse(cashier, posted.body.purchase.id, { reason: "wrong_member" });
    expect(res.status).toBe(200);
    expect(res.body.purchase).toMatchObject({
      id: posted.body.purchase.id,
      status: "reversed",
      reversible: false,
      reversibleUntil: null,
      reversal: { by: { id: cashier.id }, reason: "wrong_member", note: null, cerezasReversed: 70, shortfall: 0 },
    });

    const row = await memberRow(t, member.row.id);
    expect(row.cerezas).toBe(WELCOME_BONUS);
    expect(row.visits).toBe(0);
    expect(row.last_purchase_at).toBeNull();
    const stamp = await t.db.selectFrom("stamps").selectAll().where("purchase_id", "=", posted.body.purchase.id).executeTakeFirstOrThrow();
    expect(stamp.revoked_at).not.toBeNull();

    const rows = await audits(t, "purchase.reversed", { targetId: posted.body.purchase.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: cashier.id, actor_role: "cashier", store_id: "calle-93" });
    expect(rows[0]?.details).toMatchObject({ memberId: member.row.id, reasonCode: "wrong_member", cerezasReversed: 70, shortfall: 0, revokedStamps: 1 });

    // the receipt number is free again, and the first time at the house counts again
    const second = await register(t, cashier, member.row.id, { receiptRef });
    expect(second.status).toBe(201);
    expect(second.body.earned.stampBonus).toBe(STAMP_BONUS);
  });

  it("409 already_reversed the second time, and the cerezas leave once", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    expect((await reverse(cashier, posted.body.purchase.id)).status).toBe(200);
    const res = await reverse(cashier, posted.body.purchase.id);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("already_reversed");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS);
    expect(await audits(t, "purchase.reversed", { targetId: posted.body.purchase.id })).toHaveLength(1);
  });

  it("two reversals of the same purchase at once: exactly one happens", async () => {
    const cashier = await till(t);
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    const results = await Promise.all([reverse(cashier, posted.body.purchase.id), reverse(lead, posted.body.purchase.id, { reason: "duplicate" })]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(results.find((res) => res.status === 409)?.error?.code).toBe("already_reversed");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS);
    const reversals = await t.db.selectFrom("cereza_ledger").select("id").where("purchase_id", "=", posted.body.purchase.id).where("kind", "=", "reversal").execute();
    expect(reversals).toHaveLength(1);
  });

  it("never takes the balance below zero: what was already spent is the shortfall, owed from then on (0003)", async () => {
    const cashier = await till(t);
    const lead = await till(t, "store_lead");
    const member = await makeMember(t, { verificationLevel: 1 });
    const posted = await register(t, cashier, member.row.id); // 170
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" }); // 20 left
    const handed = await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, cashier, member.row.id), redemptionId: held.id });
    expect(handed.status).toBe(200);

    // the cashier may not leave the member owing; the lead may
    const byCashier = await reverse(cashier, posted.body.purchase.id, { reason: "refund" });
    expect(byCashier.status).toBe(403);
    expect(byCashier.error).toMatchObject({ code: "forbidden", details: { reason: "reversal_shortfall", shortfall: 50 } });
    const res = await reverse(lead, posted.body.purchase.id, { reason: "refund" });
    expect(res.status).toBe(200);
    expect(res.body.purchase.reversal).toMatchObject({ cerezasReversed: 20, shortfall: 50 });
    expect(await memberRow(t, member.row.id)).toMatchObject({ cerezas: 0, debt: 50 });
  });

  it("puts a reward the member is holding back first, so the cerezas cannot hide in the hold", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1 });
    const posted = await register(t, cashier, member.row.id); // 170
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" }); // 20 in the balance, 150 held
    const res = await reverse(cashier, posted.body.purchase.id);
    expect(res.status).toBe(200);
    expect(res.body.purchase.reversal).toMatchObject({ cerezasReversed: 70, shortfall: 0 });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS);
    const redemption = await t.db.selectFrom("redemptions").selectAll().where("id", "=", held.id).executeTakeFirstOrThrow();
    expect(redemption.status).toBe("released");
    const released = await audits(t, "redemption.released", { targetId: held.id });
    expect(released).toHaveLength(1);
    expect(released[0]).toMatchObject({ actor_type: "staff", actor_id: cashier.id });
  });
});

describe("the reason", () => {
  it("is mandatory and one of the list", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    const none = await reverse(cashier, posted.body.purchase.id, {});
    expect(none.status).toBe(400);
    expect(none.error).toMatchObject({ code: "validation_failed", fields: { reason: "required" } });
    const invented = await reverse(cashier, posted.body.purchase.id, { reason: "porque sí" });
    expect(invented.error).toMatchObject({ code: "validation_failed", fields: { reason: "invalid" } });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 70);
  });

  it("`other` needs a note, and the note is kept", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    for (const body of [{ reason: "other" }, { reason: "other", note: "   " }]) {
      const res = await reverse(cashier, posted.body.purchase.id, body);
      expect(res.status).toBe(422);
      expect(res.error).toMatchObject({ code: "reason_required", fields: { note: "required" } });
    }
    const res = await reverse(cashier, posted.body.purchase.id, { reason: "other", note: "  El cliente pidió anular  " });
    expect(res.status).toBe(200);
    expect(res.body.purchase.reversal).toMatchObject({ reason: "other", note: "El cliente pidió anular" });
  });

  it("a note with something that looks like a cedula is refused, and nothing of it reaches the books", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    const res = await reverse(cashier, posted.body.purchase.id, { reason: "other", note: `era de la cédula ${member.cedula}` });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { note: "invalid" } });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 70);
    expect(await auditText(t)).not.toContain(member.cedula);
    expect(t.logText()).not.toContain(member.cedula);
  });
});

describe("the windows", () => {
  it(`a cashier: their own entry, for ${CASHIER_REVERSAL_MINUTES} minutes`, async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const inTime = await register(t, cashier, member.row.id, { amountCop: 5_000 });
    const tooLate = await register(t, cashier, member.row.id, { amountCop: 6_000 });
    const registeredAt = new Date(inTime.body.purchase.createdAt).getTime();
    expect(new Date(inTime.body.purchase.reversibleUntil ?? 0).getTime()).toBe(registeredAt + CASHIER_REVERSAL_MINUTES * MINUTE);

    t.clock.advance((CASHIER_REVERSAL_MINUTES - 1) * MINUTE);
    expect((await reverse(cashier, inTime.body.purchase.id)).status).toBe(200);
    t.clock.advance(2 * MINUTE);
    const res = await reverse(cashier, tooLate.body.purchase.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("reversal_window_closed");
    // the house's stamp moved to the purchase that stands (0003), with its 20 cerezas
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 6 + STAMP_BONUS);
  });

  it("a cashier cannot undo a colleague's entry; the lead of the store can", async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const posted = await register(t, colleague, member.row.id);
    const res = await reverse(cashier, posted.body.purchase.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("reversal_window_closed");
    expect((await reverse(lead, posted.body.purchase.id, { reason: "duplicate" })).status).toBe(200);
  });

  it("a lead: any entry of their store until the business day ends, and not a minute of the next", async () => {
    const cashier = await till(t);
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const today = await register(t, cashier, member.row.id, { amountCop: 5_000 });
    const stale = await register(t, cashier, member.row.id, { amountCop: 6_000 });

    // as the lead sees it in the list: reversible until local midnight
    const list = await lead.client.get<{ entries: { id: string; reversible: boolean; reversibleUntil: string | null }[] }>("/counter/today", { query: { scope: "store" } });
    const entry = list.body.entries.find((item) => item.id === today.body.purchase.id);
    expect(entry?.reversible).toBe(true);
    expect(entry?.reversibleUntil).toBe(endOfBusinessDate(today.body.purchase.businessDate).toISOString());

    t.clock.advance(3 * 60 * MINUTE); // three in the afternoon, long past the cashier's fifteen minutes
    expect((await reverse(await again(t, lead), today.body.purchase.id)).status).toBe(200);

    t.clock.advance(DAY - 3 * 60 * MINUTE); // noon of the next day
    const res = await reverse(await again(t, lead), stale.body.purchase.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("reversal_window_closed");
  });

  it("a lead cannot undo an entry of another store", async () => {
    const cashier = await till(t);
    const elsewhere = await till(t, "store_lead", { storeId: "zona-g" });
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    const res = await reverse(elsewhere, posted.body.purchase.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("reversal_window_closed");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 70);
  });

  it("an admin: any entry, any store, any day", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const posted = await register(t, cashier, member.row.id);
    t.clock.advance(3 * DAY);
    const admin = await till(t, "admin", { storeId: "zona-g" });
    const res = await reverse(admin, posted.body.purchase.id, { reason: "refund" });
    expect(res.status).toBe(200);
    expect(res.body.purchase.reversal?.by.id).toBe(admin.id);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS);
  });
});

describe("what cannot be reversed at all", () => {
  it("404 for a purchase that does not exist, 400 for an id that is not one", async () => {
    const cashier = await till(t);
    const missing = await reverse(cashier, crypto.randomUUID());
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
    const malformed = await reverse(cashier, "1032456789");
    expect(malformed.status).toBe(400);
    expect(malformed.error?.code).toBe("validation_failed");
  });

  it("401 without a session", async () => {
    const res = await t.client().post(`/counter/purchases/${crypto.randomUUID()}/reverse`, { reason: "duplicate" });
    expect(res.status).toBe(401);
  });
});
