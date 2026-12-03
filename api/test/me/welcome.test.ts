import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type {
  ConsumeRedemptionResponse,
  CounterRedeemResponse,
  CreateRedemptionResponse,
  HomeDocument,
  MemberSessionResponse,
  ResolveMemberResponse,
} from "@/src/contract/api";
import { WELCOME_REWARD_ID } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { voidRedemption } from "../../src/domain/redemptions";
import { ensureWalletPass } from "../../src/passes/store";
import { DAY, ledgerRows, memberRow, refFor, standAtNoon, till, type Till } from "../counter/helpers";
import type { TestApp } from "../helpers/app";
import { makeMember, makeStaff, memberClient, setFlag, staffClient } from "../helpers/factories";
import { walletApp } from "../passes/helpers";

/**
 * Schema 12: the welcome experience («Tu primera experiencia de café premium»). Every member takes
 * it once, free (0 cerezas, no verification asked), held in the app and handed over at the counter
 * with the app's rotating QR (`LBT1.`); the Wallet card (`BRJ1.`) still never redeems.
 */

let t: TestApp;

beforeAll(async () => {
  ({ t } = await walletApp());
  await setFlag(t, "redeem", true);
  await setFlag(t, "counter_redeem", true);
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

function hold(browser: Awaited<ReturnType<typeof memberClient>>) {
  return browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: WELCOME_REWARD_ID }, { idempotencyKey: true });
}

function consume(who: Till, memberId: string, redemptionId: string, memberRef = refFor(t, who, memberId)) {
  return who.client.post<ConsumeRedemptionResponse>("/counter/redemptions/consume", { memberRef, redemptionId });
}

function appQr(memberId: string): string {
  return t.ctx.tokens.issueCounterToken(memberId, t.clock.now()).token;
}

async function cardCodeOf(memberId: string): Promise<string> {
  const pass = await ensureWalletPass(t.db, memberId, "apple", t.clock.now());
  return t.ctx.passes.cardCodeOf({ serial: pass.serial, codeVersion: pass.code_version });
}

function resolve(who: Till, body: Record<string, unknown>) {
  return who.client.post<ResolveMemberResponse>("/counter/members/resolve", body);
}

async function welcomeRows(memberId: string) {
  return t.db.selectFrom("redemptions").selectAll().where("member_id", "=", memberId).where("reward_id", "=", "welcome").orderBy("created_at").execute();
}

describe("the welcome experience in the app", () => {
  it("a new member (level 0, no cerezas) sees it available, holds it for free, and no ledger row is written", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { verificationLevel: 0, cerezas: 0 });
    const browser = await memberClient(t, member.row.id);

    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.member.welcomeAvailable).toBe(true);
    expect(home.rewards[0]).toEqual({ id: "welcome", cost: 0, requiredLevel: 0, available: true, blockedBy: null });
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.welcomeAvailable).toBe(true);

    const rowsBefore = await ledgerRows(t, member.row.id);
    const res = await hold(browser);
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    expect(res.body.redemption).toMatchObject({ rewardId: "welcome", cost: 0, status: "held" });
    // still available while it only waits: it can be released or run out
    expect(res.body.member).toMatchObject({ cerezas: 0, activeRedemptionId: res.body.redemption.id, welcomeAvailable: true });
    expect(await ledgerRows(t, member.row.id)).toBe(rowsBefore);

    // cancelled: nothing goes back (nothing left), and it can be held again
    const released = await browser.delete<CreateRedemptionResponse>(`/me/redemptions/${res.body.redemption.id}`);
    expect(released.status, JSON.stringify(released.error)).toBe(200);
    expect(await ledgerRows(t, member.row.id)).toBe(rowsBefore);
    expect((await hold(browser)).status).toBe(201);
  });

  it("a hold that runs out gives nothing back and writes nothing", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { verificationLevel: 0, cerezas: 0 });
    const browser = await memberClient(t, member.row.id);
    expect((await hold(browser)).status).toBe(201);
    const rowsBefore = await ledgerRows(t, member.row.id);
    t.clock.advance(11 * 60_000);
    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.activeRedemption).toBeNull();
    expect(home.member.welcomeAvailable).toBe(true);
    expect((await welcomeRows(member.row.id))[0]?.status).toBe("expired");
    expect(await ledgerRows(t, member.row.id)).toBe(rowsBefore);
  });

  it("without a session, or with a staff session, it is 401", async () => {
    expect((await t.client().post("/me/redemptions", { rewardId: "welcome" }, { idempotencyKey: true })).status).toBe(401);
    for (const role of ["cashier", "store_lead", "admin"] as const) {
      const staff = await makeStaff(t, { role, storeIds: role === "admin" ? [] : ["calle-93"] });
      const browser = await staffClient(t, staff.row.id, role === "admin" ? null : "calle-93");
      expect((await browser.post("/me/redemptions", { rewardId: "welcome" }, { idempotencyKey: true })).status, role).toBe(401);
    }
  });
});

describe("handed over at the counter, once per member", () => {
  it("each role hands it over with the app's QR; afterwards it is gone from the list and a second hold is 409 reward_already_claimed", async () => {
    for (const role of ["cashier", "store_lead", "admin"] as const) {
      standAtNoon(t);
      t.clock.advance(DAY);
      const who = await till(t, role);
      const member = await makeMember(t, { verificationLevel: 0, cerezas: 0 });
      const browser = await memberClient(t, member.row.id);
      const held = await hold(browser);
      expect(held.status, role).toBe(201);

      const byApp = await resolve(who, { token: appQr(member.row.id) });
      expect(byApp.status, JSON.stringify(byApp.error)).toBe(200);
      expect(byApp.body.member.welcomeAvailable).toBe(true);
      const handed = await consume(who, member.row.id, held.body.redemption.id, byApp.body.memberRef);
      expect(handed.status, `${role} ${JSON.stringify(handed.error)}`).toBe(200);
      expect(handed.body.redemption).toMatchObject({ rewardId: "welcome", cost: 0, status: "consumed" });
      expect(handed.body.member.welcomeAvailable).toBe(false);
      expect(handed.body.member.rewards?.map((reward) => reward.id)).not.toContain("welcome");

      const home = (await browser.get<HomeDocument>("/me/home")).body;
      expect(home.member.welcomeAvailable).toBe(false);
      expect(home.rewards.map((reward) => reward.id)).toEqual(["cappuccino", "invite", "bagPaz"]);

      // another day, so the daily cap is not what refuses it
      t.clock.advance(DAY);
      const again = await hold(browser);
      expect(again.status, role).toBe(409);
      expect(again.error?.code).toBe("reward_already_claimed");
      expect((await memberRow(t, member.row.id)).cerezas).toBe(0);
    }
  });

  it("without a session the counter routes are 401", async () => {
    expect((await t.client().post("/counter/redemptions/consume", { memberRef: "x", redemptionId: crypto.randomUUID() })).status).toBe(401);
    expect((await t.client().post("/counter/redemptions", { presenceRef: "x", rewardId: "welcome" }, { idempotencyKey: true })).status).toBe(401);
  });

  it("the Wallet card (BRJ1) never hands it over nor redeems it: 403 card_code_not_for_redeem", async () => {
    standAtNoon(t);
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 0, cerezas: 0 });
    const browser = await memberClient(t, member.row.id);
    const held = await hold(browser);
    const code = await cardCodeOf(member.row.id);

    const byCard = await resolve(cashier, { token: code });
    expect(byCard.status, JSON.stringify(byCard.error)).toBe(200);
    const refused = await consume(cashier, member.row.id, held.body.redemption.id, byCard.body.memberRef);
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("card_code_not_for_redeem");
    expect((await resolve(cashier, { token: code, purpose: "redeem" })).error?.code).toBe("card_code_not_for_redeem");
    expect((await welcomeRows(member.row.id))[0]?.status).toBe("held");
  });

  it("started at the till with the app's QR read for a redemption: once; a second time is 409 reward_already_claimed", async () => {
    standAtNoon(t);
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 0, cerezas: 0 });
    const presence = await resolve(cashier, { token: appQr(member.row.id), purpose: "redeem" });
    expect(presence.status, JSON.stringify(presence.error)).toBe(200);
    const first = await cashier.client.post<CounterRedeemResponse>("/counter/redemptions", { presenceRef: presence.body.presenceRef, rewardId: "welcome" }, { idempotencyKey: true });
    expect(first.status, JSON.stringify(first.error)).toBe(201);
    expect(first.body.redemption).toMatchObject({ rewardId: "welcome", cost: 0, status: "consumed", initiatedBy: "counter" });
    expect(first.body.member.welcomeAvailable).toBe(false);

    t.clock.advance(DAY);
    const cashierAgain = await till(t);
    const second = await resolve(cashierAgain, { token: appQr(member.row.id), purpose: "redeem" });
    const refused = await cashierAgain.client.post("/counter/redemptions", { presenceRef: second.body.presenceRef, rewardId: "welcome" }, { idempotencyKey: true });
    expect(refused.status).toBe(409);
    expect(refused.error?.code).toBe("reward_already_claimed");
  });

  it("a void opens it again and moves no cerezas; the database holds one delivered welcome per member", async () => {
    standAtNoon(t);
    const cashier = await till(t);
    const admin = await makeStaff(t, { role: "admin", storeIds: [] });
    const member = await makeMember(t, { verificationLevel: 0, cerezas: 0 });
    const browser = await memberClient(t, member.row.id);
    const held = await hold(browser);
    expect((await consume(cashier, member.row.id, held.body.redemption.id)).status).toBe(200);
    const rowsBefore = await ledgerRows(t, member.row.id);

    const delivered = (await welcomeRows(member.row.id))[0];
    if (!delivered) throw new Error("no welcome row");
    // a second delivered welcome cannot exist, even written by hand
    await expect(
      t.db
        .insertInto("redemptions")
        .values({ member_id: member.row.id, reward_id: "welcome", cost: 0, status: "consumed", idempotency_key: crypto.randomUUID(), created_at: t.clock.now(), expires_at: new Date(t.clock.now().getTime() + 60_000), consumed_at: t.clock.now(), consumed_by: cashier.id, consumed_store_id: "calle-93", rule_version: 3 })
        .execute(),
    ).rejects.toMatchObject({ code: "23505" });
    // a cost of 0 is only the welcome's
    await expect(
      t.db
        .insertInto("redemptions")
        .values({ member_id: member.row.id, reward_id: "invite", cost: 0, idempotency_key: crypto.randomUUID(), created_at: t.clock.now(), expires_at: new Date(t.clock.now().getTime() + 60_000), rule_version: 3 })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    await withMemberLock(t.db, member.row.id, (trx, row) => voidRedemption(trx, row, delivered, { staffId: admin.row.id, reason: "not_delivered", note: null, now: t.clock.now() }));
    expect(await ledgerRows(t, member.row.id)).toBe(rowsBefore);
    expect((await browser.get<HomeDocument>("/me/home")).body.member.welcomeAvailable).toBe(true);
  });
});
