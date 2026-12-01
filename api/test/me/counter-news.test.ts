import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CounterRedeemResponse, CounterVoidResponse, HomeDocument, ResolveMemberResponse } from "@/src/contract/api";

import { withMemberLock } from "../../src/db/tx";
import { voidRedemption } from "../../src/domain/redemptions";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeCounterRedemption, makeHeldRedemption, makeMember, makePilotStore, makeStaff, memberClient, staffClient } from "../helpers/factories";

/**
 * `GET /me/home?since=`: the member's phone is told at once when a cashier spends their cerezas at
 * the till (`news.redeemedAtCounter`) and when a lead voids a redemption (`news.voided`).
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t);
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

async function lastSeen(browser: Awaited<ReturnType<typeof memberClient>>): Promise<string> {
  return (await browser.get<HomeDocument>("/me/home")).body.member.lastLedgerId ?? "";
}

async function newsSince(browser: Awaited<ReturnType<typeof memberClient>>, since: string) {
  return (await browser.get<HomeDocument>("/me/home", { query: { since } })).body.news;
}

describe("news of the till", () => {
  it("over HTTP: the till reads the code, redeems a cappuccino, the phone is told once; the lead voids it, the phone is told once", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 420 });
    const phone = await memberClient(t, member.row.id);
    const cashierRow = await makeStaff(t, { role: "cashier" });
    const leadRow = await makeStaff(t, { role: "store_lead" });
    const cashier = await staffClient(t, cashierRow.row.id);
    const lead = await staffClient(t, leadRow.row.id);

    const seen = await lastSeen(phone);
    const token = (await phone.get<{ token: string }>("/me/counter-token")).body.token;
    const resolved = await cashier.post<ResolveMemberResponse>("/counter/members/resolve", { token, purpose: "redeem" });
    const redeemed = await cashier.post<CounterRedeemResponse>(
      "/counter/redemptions",
      { presenceRef: resolved.body.presenceRef, rewardId: "cappuccino" },
      { idempotencyKey: true },
    );
    expect(redeemed.status).toBe(201);
    const redemptionId = redeemed.body.redemption.id;

    const afterRedeem = (await phone.get<HomeDocument>("/me/home", { query: { since: seen } })).body;
    expect(afterRedeem.member.cerezas).toBe(120);
    expect(afterRedeem.news).toEqual({
      earned: 0,
      stamps: [],
      levelUp: null,
      redeemedAtCounter: [{ redemptionId, rewardId: "cappuccino", cost: 300, storeId: "calle-93", at: redeemed.body.redemption.consumedAt }],
      voided: [],
    });
    // seen now: not told again
    const seenAfterRedeem = afterRedeem.member.lastLedgerId ?? "";
    expect(await newsSince(phone, seenAfterRedeem)).toBeNull();

    const voided = await lead.post<CounterVoidResponse>(`/counter/redemptions/${redemptionId}/void`, { reason: "wrong_member" });
    expect(voided.status).toBe(200);
    const afterVoid = (await phone.get<HomeDocument>("/me/home", { query: { since: seenAfterRedeem } })).body;
    expect(afterVoid.member.cerezas).toBe(420);
    expect(afterVoid.news).toEqual({
      earned: 0,
      stamps: [],
      levelUp: null,
      redeemedAtCounter: [],
      voided: [{ redemptionId, rewardId: "cappuccino", cost: 300, storeId: "calle-93", at: voided.body.redemption.voidedAt }],
    });
    expect(await newsSince(phone, afterVoid.member.lastLedgerId ?? "")).toBeNull();
  });

  it("made and voided while the app was away: in neither list", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const phone = await memberClient(t, member.row.id);
    const seen = await lastSeen(phone);
    const lead = await makeStaff(t, { role: "store_lead" });
    const given = await makeCounterRedemption(t, member.row.id);
    await withMemberLock(t.db, member.row.id, (trx, row) => voidRedemption(trx, row, given, { staffId: lead.row.id, reason: "wrong_reward", note: null, now: t.clock.now() }));
    expect(await newsSince(phone, seen)).toEqual({ earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [] });
  });

  it("a reward the member held in the app is not a till redemption; a cancelled hold is not a void", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const phone = await memberClient(t, member.row.id);
    const seen = await lastSeen(phone);
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    expect((await phone.delete(`/me/redemptions/${held.id}`)).status).toBeLessThan(300);
    expect(await newsSince(phone, seen)).toEqual({ earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [] });
  });

  it("a held reward handed over and then voided: the phone is told of the void", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const phone = await memberClient(t, member.row.id);
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const seen = await lastSeen(phone);
    const cashier = await makeStaff(t, { role: "cashier" });
    const lead = await makeStaff(t, { role: "store_lead" });
    await t.db.updateTable("redemptions").set({ status: "consumed", consumed_at: t.clock.now(), consumed_by: cashier.row.id, consumed_store_id: "calle-93" }).where("id", "=", held.id).execute();
    const consumed = await t.db.selectFrom("redemptions").selectAll().where("id", "=", held.id).executeTakeFirstOrThrow();
    await withMemberLock(t.db, member.row.id, (trx, row) => voidRedemption(trx, row, consumed, { staffId: lead.row.id, reason: "not_delivered", note: null, now: t.clock.now() }));
    const news = await newsSince(phone, seen);
    expect(news?.redeemedAtCounter).toEqual([]);
    expect(news?.voided).toEqual([expect.objectContaining({ redemptionId: held.id, rewardId: "invite", cost: 150, storeId: "calle-93" })]);
  });
});
