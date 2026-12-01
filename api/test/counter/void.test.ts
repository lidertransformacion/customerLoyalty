import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CounterTodayResponse, CounterVoidResponse } from "@/src/contract/api";
import { LEAD_VOIDS_PER_DAY } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeCounterRedemption, makeHeldRedemption, makeMember, makePilotStore, makeStaff, staffClient } from "../helpers/factories";
import { again, auditText, audits, DAY, HOUR, memberRow, standAtNoon, till, type Till } from "./helpers";

/** `POST /counter/redemptions/:id/void` (lead or admin at their store, the same day) and the redemptions of `GET /counter/today`. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  await makePilotStore(t, "usaquen");
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

function voidIt(who: Till, id: string, body: Record<string, unknown> = { reason: "wrong_member" }) {
  return who.client.post<CounterVoidResponse>(`/counter/redemptions/${id}/void`, body);
}

/** A cappuccino handed over at the till by `cashier` (one is made when omitted) to a new member. */
async function delivered(options: { cashier?: Till; storeId?: string; at?: Date; cedula?: string } = {}) {
  const member = await makeMember(t, { verificationLevel: 1, cerezas: 500, ...(options.cedula ? { cedula: options.cedula } : {}) });
  const redemption = await makeCounterRedemption(t, member.row.id, {
    rewardId: "cappuccino",
    ...(options.cashier ? { staffId: options.cashier.id } : {}),
    ...(options.storeId ? { storeId: options.storeId } : {}),
    ...(options.at ? { at: options.at } : {}),
  });
  return { member, redemption };
}

describe("a lead voids the same day", () => {
  it("the cerezas come back at the store of the hand-over; the row says who, when and why; the day's allowance does not come back", async () => {
    standAtNoon(t);
    const lead = await till(t, "store_lead");
    const { member, redemption } = await delivered();
    expect((await memberRow(t, member.row.id)).cerezas).toBe(200);

    const res = await voidIt(lead, redemption.id, { reason: "other", note: "  Lo pidió por error  " });
    expect(res.status).toBe(200);
    expect(res.body.redemption).toMatchObject({ id: redemption.id, status: "consumed", initiatedBy: "counter" });
    expect(res.body.redemption.voidedAt).not.toBeNull();
    expect(res.body.member).toMatchObject({ cerezas: 500, redeemedToday: 1 });

    const row = await t.db.selectFrom("redemptions").selectAll().where("id", "=", redemption.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ voided_by: lead.id, void_reason: "other", void_note: "Lo pidió por error" });
    const back = await t.db.selectFrom("cereza_ledger").selectAll().where("redemption_id", "=", redemption.id).where("kind", "=", "redemption_release").execute();
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ delta: 300, store_id: "calle-93", balance_after: 500 });

    const [audit] = await audits(t, "redemption.voided", { targetId: redemption.id });
    expect(audit).toMatchObject({ actor_id: lead.id, actor_role: "store_lead", store_id: "calle-93" });
    expect(audit?.details).toEqual({ memberId: member.row.id, rewardId: "cappuccino", cost: 300, reason: "other", hasNote: true, initiatedBy: "counter" });
    expect(await auditText(t)).not.toContain("Lo pidió por error");
  });

  it("a reward held in the app and handed over can be voided too", async () => {
    const lead = await till(t, "store_lead");
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const memberRef = t.ctx.tokens.issueMemberRef({ memberId: member.row.id, staffId: cashier.id, storeId: "calle-93", identifiedBy: "qr" }, t.clock.now()).memberRef;
    expect((await cashier.client.post("/counter/redemptions/consume", { memberRef, redemptionId: held.id })).status).toBe(200);
    const res = await voidIt(lead, held.id, { reason: "not_delivered" });
    expect(res.status).toBe(200);
    expect(res.body.member.cerezas).toBe(300);
  });

  it("twice is 409 already_voided, also when two arrive at once; the cerezas come back once", async () => {
    const lead = await till(t, "store_lead");
    const otherLead = await till(t, "store_lead");
    const { member, redemption } = await delivered();
    const [a, b] = await Promise.all([voidIt(lead, redemption.id), voidIt(otherLead, redemption.id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((res) => res.status === 409)?.error?.code).toBe("already_voided");
    expect((await voidIt(lead, redemption.id)).error?.code).toBe("already_voided");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(500);
  });
});

describe("who may not, and when not", () => {
  it("a cashier is refused by role: 403 forbidden", async () => {
    const cashier = await till(t);
    const { redemption } = await delivered();
    const res = await voidIt(cashier, redemption.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("forbidden");
  });

  it("the next day a lead is refused: 403 void_window_closed (the admin voids it from the panel)", async () => {
    standAtNoon(t);
    const { redemption } = await delivered();
    t.clock.advance(DAY);
    const lead = await till(t, "store_lead");
    const res = await voidIt(lead, redemption.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("void_window_closed");
  });

  it("a lead never voids their own hand-over: 403 forbidden; nor an admin at the counter", async () => {
    for (const role of ["store_lead", "admin"] as const) {
      const who = await till(t, role);
      const { redemption } = await delivered({ cashier: who });
      const res = await voidIt(who, redemption.id);
      expect(res.status, role).toBe(403);
      expect(res.error?.code, role).toBe("forbidden");
    }
  });

  it("an admin at the counter voids a colleague's hand-over, without the lead's cap", async () => {
    standAtNoon(t);
    const admin = await till(t, "admin");
    for (let index = 0; index < LEAD_VOIDS_PER_DAY + 1; index += 1) {
      const { redemption } = await delivered();
      expect((await voidIt(admin, redemption.id)).status).toBe(200);
    }
  });

  it("nobody voids on the account with their own cedula: 403 self_redemption_blocked", async () => {
    const { member, redemption } = await delivered();
    const staff = await makeStaff(t, { role: "store_lead", cedula: member.cedula });
    const self: Till = { staff, id: staff.row.id, storeId: "calle-93", client: await staffClient(t, staff.row.id) };
    const res = await voidIt(self, redemption.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("self_redemption_blocked");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(200);
  });

  it(`a lead's ${LEAD_VOIDS_PER_DAY + 1}th void of the day is 429 rate_limited until local midnight`, async () => {
    standAtNoon(t);
    const lead = await till(t, "store_lead");
    for (let index = 0; index < LEAD_VOIDS_PER_DAY; index += 1) {
      const { redemption } = await delivered();
      expect((await voidIt(lead, redemption.id)).status).toBe(200);
    }
    const { redemption } = await delivered();
    const res = await voidIt(lead, redemption.id);
    expect(res.status).toBe(429);
    expect(res.error?.code).toBe("rate_limited");
    expect(res.error?.retryAfter).toBeGreaterThan(11 * 3600);
    expect(res.error?.retryAfter).toBeLessThanOrEqual(12 * 3600);
    // another lead still may
    expect((await voidIt(await till(t, "store_lead"), redemption.id)).status).toBe(200);
  });

  it("another store's redemption, one that is only held, and one that does not exist: 404 not_found", async () => {
    const lead = await till(t, "store_lead");
    const { redemption: elsewhere } = await delivered({ storeId: "zona-g" });
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const held = await makeHeldRedemption(t, member.row.id);
    for (const id of [elsewhere.id, held.id, crypto.randomUUID()]) {
      const res = await voidIt(lead, id);
      expect(res.status).toBe(404);
      expect(res.error?.code).toBe("not_found");
    }
  });

  it("the reason is required; `other` needs a note (422 reason_required); a note that looks like a cedula is 400", async () => {
    const lead = await till(t, "store_lead");
    const { member, redemption } = await delivered();
    expect((await voidIt(lead, redemption.id, {})).error).toMatchObject({ code: "validation_failed", fields: { reason: "required" } });
    expect((await voidIt(lead, redemption.id, { reason: "porque si" })).error).toMatchObject({ code: "validation_failed", fields: { reason: "invalid" } });
    const noNote = await voidIt(lead, redemption.id, { reason: "other", note: "   " });
    expect(noNote.status).toBe(422);
    expect(noNote.error?.code).toBe("reason_required");
    const cedulaNote = await voidIt(lead, redemption.id, { reason: "wrong_member", note: `era ${member.cedula}` });
    expect(cedulaNote.status).toBe(400);
    expect(cedulaNote.error).toMatchObject({ code: "validation_failed", fields: { note: "invalid" } });
    expect((await memberRow(t, member.row.id)).cerezas).toBe(200);
  });
});

describe("GET /counter/today: the redemptions of the day", () => {
  it("a cashier sees their own hand-overs; a lead the store's with whether each may be voided; totals count delivered and not voided", async () => {
    standAtNoon(t);
    // a house of its own, so the store's day holds only what this test did
    const cashier = await till(t, "cashier", { storeId: "usaquen" });
    const lead = await till(t, "store_lead", { storeId: "usaquen" });
    const a = await delivered({ cashier, storeId: "usaquen" });
    const b = await delivered({ cashier, storeId: "usaquen" });
    const own = await delivered({ cashier: lead, storeId: "usaquen" });
    t.clock.advance(HOUR);
    expect((await voidIt(lead, b.redemption.id)).status).toBe(200);

    const mine = (await cashier.client.get<CounterTodayResponse>("/counter/today")).body;
    expect(mine.redemptions?.map((entry) => entry.id)).toEqual([b.redemption.id, a.redemption.id]);
    expect(mine.redemptions?.[0]).toMatchObject({
      rewardId: "cappuccino",
      cost: 300,
      initiatedBy: "counter",
      staff: { id: cashier.id },
      memberFirstName: "Laura",
      memberLastInitial: "G.",
      memberCedulaLast4: b.member.cedula.slice(-4),
      voidable: false,
      voidableUntil: null,
    });
    expect(mine.redemptions?.[0]?.voidedAt).not.toBeNull();
    expect(mine.totals).toMatchObject({ redemptions: 1, cerezasRedeemed: 300 });
    expect(JSON.stringify(mine)).not.toContain(a.member.row.id);

    const store = (await lead.client.get<CounterTodayResponse>("/counter/today", { query: { scope: "store" } })).body;
    const byId = new Map(store.redemptions?.map((entry) => [entry.id, entry]));
    expect(byId.get(a.redemption.id)).toMatchObject({ voidable: true, voidableUntil: expect.any(String) });
    expect(byId.get(b.redemption.id)).toMatchObject({ voidable: false });
    // their own hand-over is another lead's to void
    expect(byId.get(own.redemption.id)).toMatchObject({ voidable: false });
    expect(store.totals).toMatchObject({ redemptions: 2, cerezasRedeemed: 600 });

    // tomorrow the list starts empty
    t.clock.advance(DAY);
    const tomorrow = (await (await again(t, cashier)).client.get<CounterTodayResponse>("/counter/today")).body;
    expect(tomorrow.redemptions).toEqual([]);
    expect(tomorrow.totals).toMatchObject({ redemptions: 0, cerezasRedeemed: 0 });
  });

  it(`a lead with ${LEAD_VOIDS_PER_DAY} voids today sees nothing voidable`, async () => {
    standAtNoon(t);
    const lead = await till(t, "store_lead");
    for (let index = 0; index < LEAD_VOIDS_PER_DAY; index += 1) {
      const { redemption } = await delivered();
      await voidIt(lead, redemption.id);
    }
    const { redemption } = await delivered();
    const store = (await lead.client.get<CounterTodayResponse>("/counter/today", { query: { scope: "store" } })).body;
    expect(store.redemptions?.find((entry) => entry.id === redemption.id)).toMatchObject({ voidable: false, voidableUntil: null });
  });
});
