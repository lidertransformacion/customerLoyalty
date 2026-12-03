import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { COUNTER_TOKEN_PREFIX, type CounterTokenResponse, type HomeDocument, type LedgerEntryView, type MemberSessionResponse, type Page } from "@/src/contract/api";
import { COUNTER_TOKEN_REFRESH_SECONDS, COUNTER_TOKEN_SECONDS, RULE_VERSION, STAMP_BONUS, stampFreshUntil, type StampFamily } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { postLedger } from "../../src/domain/ledger";
import { reversePurchase } from "../../src/domain/purchases";
import { createTestApp, type TestApp } from "../helpers/app";
import { grantConsent, makeCampaign, makeHeldRedemption, makeMember, makePilotStore, makePolicy, makePurchase, makeStaff, memberClient, setFlag } from "../helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePolicy(t, "test-1");
  await makePilotStore(t);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "redeem", true);
  await setFlag(t, "wallet", false);
  await setFlag(t, "campaigns", false);
});

/** Stamps written straight into the logbook, for a member who has been around. */
async function giveStamps(memberId: string, stamps: [StampFamily, string][]): Promise<void> {
  const earnedAt = new Date(t.clock.now().getTime() - 86_400_000);
  for (const [family, key] of stamps) {
    await t.db
      .insertInto("stamps")
      .values({ member_id: memberId, family, stamp_key: key, earned_at: earnedAt, fresh_until: stampFreshUntil(earnedAt), rule_version: RULE_VERSION })
      .execute();
  }
}

/** Ledger rows that are nobody's purchase, to make a long ledger quickly. */
async function adjust(memberId: string, deltas: number[]): Promise<void> {
  await withMemberLock(t.db, memberId, async (trx) => {
    for (const delta of deltas) {
      await postLedger(trx, memberId, { kind: "adjustment", delta, sourceType: "adjustment", sourceId: crypto.randomUUID(), actor: { type: "system" }, note: "prueba" });
    }
  });
}

describe("GET /me/home", () => {
  it("is everything Home draws, in one answer", async () => {
    const member = await makeMember(t, { name: "Camila Restrepo" });
    const purchase = await makePurchase(t, member.row.id, { amountCop: 50_000 });
    const browser = await memberClient(t, member.row.id);
    const res = await browser.get<HomeDocument>("/me/home");
    expect(res.status).toBe(200);
    const home = res.body;

    expect(home.member).toMatchObject({ id: member.row.id, name: "Camila Restrepo", cerezas: 170, stampCount: 1, visits: 1, verificationLevel: 0 });
    // the same member the cheap poll sees
    expect(home.member).toEqual((await browser.get<MemberSessionResponse>("/me")).body.member);

    // newest first
    expect(home.ledger.map((row) => [row.kind, row.delta, row.balanceAfter])).toEqual([
      ["stamp_bonus", STAMP_BONUS, 170],
      ["purchase", 50, 150],
      ["welcome", 100, 100],
    ]);
    expect(home.ledger[1]).toMatchObject({ purchaseId: purchase.purchase.id, storeId: "calle-93" });
    expect(home.ledger[0]?.labelArgs).toMatchObject({ stampKey: "place:calle-93", stampFamily: "place" });
    expect(home.member.lastLedgerId).toBe(home.ledger[0]?.id);
    expect(home.ledgerCursor).toBeNull();

    expect(home.stamps).toHaveLength(1);
    expect(home.stamps[0]).toMatchObject({ family: "place", key: "place:calle-93", storeId: "calle-93" });

    // level 0: every reward waits for the cedula to be seen, but the welcome (0012) asks for nothing
    expect(home.rewards).toEqual([
      { id: "welcome", cost: 0, requiredLevel: 0, available: true, blockedBy: null },
      { id: "cappuccino", cost: 300, requiredLevel: 1, available: false, blockedBy: "verification_required" },
      { id: "invite", cost: 150, requiredLevel: 1, available: false, blockedBy: "verification_required" },
      { id: "bagPaz", cost: 1000, requiredLevel: 2, available: false, blockedBy: "verification_required" },
    ]);
    expect(home.activeRedemption).toBeNull();

    // Monday: the house order, nothing personalised, no message
    expect(home.sections).toEqual(["card", "courtesy", "rewards", "picks", "roasts", "logbook", "events", "ledger"]);
    expect(home).toMatchObject({ picks: [], roasts: [], greeting: null, campaign: null, tasteAnswers: [], news: null, personalised: false });
    expect(Math.abs(Date.parse(home.serverTime) - t.clock.now().getTime())).toBeLessThan(5000);
    expect(res.text).not.toContain(member.cedula);
  });

  it("says which rewards can be taken and why the others cannot", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 320 });
    const browser = await memberClient(t, member.row.id);
    const blocks = async () => Object.fromEntries((await browser.get<HomeDocument>("/me/home")).body.rewards.map((reward) => [reward.id, reward.blockedBy]));

    expect(await blocks()).toEqual({ welcome: null, cappuccino: null, invite: null, bagPaz: "verification_required" });

    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const holding = await browser.get<HomeDocument>("/me/home");
    expect(holding.body.activeRedemption).toMatchObject({ id: hold.id, rewardId: "invite", cost: 150, status: "held" });
    expect(holding.body.member).toMatchObject({ cerezas: 170, activeRedemptionId: hold.id });
    expect(await blocks()).toEqual({ welcome: "hold_active", cappuccino: "hold_active", invite: "hold_active", bagPaz: "verification_required" });

    await browser.delete(`/me/redemptions/${hold.id}`);
    await t.db.updateTable("members").set({ redemptions_frozen_until: new Date(t.clock.now().getTime() + 3_600_000) }).where("id", "=", member.row.id).execute();
    expect(await blocks()).toEqual({ welcome: "redemptions_frozen", cappuccino: "redemptions_frozen", invite: "redemptions_frozen", bagPaz: "verification_required" });
    await t.db.updateTable("members").set({ redemptions_frozen_until: null }).where("id", "=", member.row.id).execute();

    await setFlag(t, "redeem", false);
    expect(await blocks()).toEqual({ welcome: "feature_off", cappuccino: "feature_off", invite: "feature_off", bagPaz: "feature_off" });
    await setFlag(t, "redeem", true);

    const poor = await memberClient(t, (await makeMember(t, { verificationLevel: 1, cerezas: 200 })).row.id);
    const rewards = (await poor.get<HomeDocument>("/me/home")).body.rewards;
    expect(rewards.find((reward) => reward.id === "cappuccino")).toMatchObject({ available: false, blockedBy: "insufficient" });
    expect(rewards.find((reward) => reward.id === "invite")).toMatchObject({ available: true, blockedBy: null });
  });

  it("gives back the cerezas of a hold that ran out before it reads anything", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "cappuccino" });
    const browser = await memberClient(t, member.row.id);
    t.clock.advance(10 * 60_000 + 1000);

    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.member).toMatchObject({ cerezas: 300, activeRedemptionId: null });
    expect(home.activeRedemption).toBeNull();
    expect(home.ledger.map((row) => [row.kind, row.delta])).toEqual([
      ["redemption_release", 300],
      ["redemption", -300],
      ["welcome", 300],
    ]);
    expect(home.ledger[0]).toMatchObject({ redemptionId: hold.id, labelArgs: { rewardId: "cappuccino" } });
    expect(home.rewards.find((reward) => reward.id === "cappuccino")).toMatchObject({ available: true });
    // read again: settled once, not twice
    expect((await browser.get<HomeDocument>("/me/home")).body.ledger).toHaveLength(3);
  });

  it("shows the wallet section only while the wallet is switched on", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    expect((await browser.get<HomeDocument>("/me/home")).body.sections).not.toContain("wallet");
    await setFlag(t, "wallet", true);
    expect((await browser.get<HomeDocument>("/me/home")).body.sections).toEqual(["card", "courtesy", "rewards", "picks", "roasts", "wallet", "logbook", "events", "ledger"]);
  });

  it("carries the taste answers and no campaign while campaigns are off", async () => {
    const member = await makeMember(t);
    await grantConsent(t, member.row.id, "personalisation");
    await setFlag(t, "taste_questions", true);
    const browser = await memberClient(t, member.row.id);
    await browser.put("/me/taste-answers", { answers: [{ question: "coffee_style", answer: "plant_milk" }] });
    await makeCampaign(t);
    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.tasteAnswers.map((answer) => [answer.question, answer.answer])).toEqual([["coffee_style", "plant_milk"]]);
    expect(home.member.consents.personalisation.granted).toBe(true);
    expect(home.campaign).toBeNull();
    await setFlag(t, "taste_questions", false);
  });

  describe("?since=<ledgerId>: what happened since the app last looked", () => {
    it("is null when nothing happened, and tells of the purchase when one did", async () => {
      const member = await makeMember(t);
      const browser = await memberClient(t, member.row.id);
      const seen = (await browser.get<HomeDocument>("/me/home")).body.member.lastLedgerId ?? "";
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: seen } })).body.news).toBeNull();

      await makePurchase(t, member.row.id, { amountCop: 50_000 });
      // the poll notices the ledger moved; Home says what to celebrate
      expect((await browser.get<MemberSessionResponse>("/me")).body.member.lastLedgerId).not.toBe(seen);
      const home = (await browser.get<HomeDocument>("/me/home", { query: { since: seen } })).body;
      expect(home.news).toMatchObject({ earned: 50 + STAMP_BONUS, levelUp: null });
      expect(home.news?.stamps.map((stamp) => stamp.key)).toEqual(["place:calle-93"]);

      // seen now: nothing new the next time
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: home.member.lastLedgerId ?? "" } })).body.news).toBeNull();
      // and without `since` there is never news
      expect((await browser.get<HomeDocument>("/me/home")).body.news).toBeNull();
    });

    it("a second visit to the same house earns the ticket and no new stamp", async () => {
      const member = await makeMember(t);
      await makePurchase(t, member.row.id, { amountCop: 20_000 });
      const browser = await memberClient(t, member.row.id);
      const seen = (await browser.get<HomeDocument>("/me/home")).body.member.lastLedgerId ?? "";
      await makePurchase(t, member.row.id, { amountCop: 33_900 });
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: seen } })).body.news).toEqual({ earned: 33, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [] });
    });

    it("announces the level when the new stamp is the one that lifts it", async () => {
      const member = await makeMember(t);
      await giveStamps(member.row.id, [
        ["welcome", "welcome:1"],
        ["welcome", "welcome:2"],
        ["profile", "profile:PAZ"],
        ["profile", "profile:LIBRE"],
        ["method", "method:v60"],
      ]);
      const browser = await memberClient(t, member.row.id);
      const before = (await browser.get<HomeDocument>("/me/home")).body;
      expect(before.member.level.earned).toBe("rumbo");

      await makePurchase(t, member.row.id, { amountCop: 10_000 });
      const after = (await browser.get<HomeDocument>("/me/home", { query: { since: before.member.lastLedgerId ?? "" } })).body;
      expect(after.member).toMatchObject({ stampCount: 6, level: { earned: "travesia", held: "travesia" } });
      expect(after.news).toMatchObject({ earned: 10 + STAMP_BONUS, levelUp: "travesia" });

      // a later purchase that changes no level announces none
      await makePurchase(t, member.row.id, { amountCop: 10_000 });
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: after.member.lastLedgerId ?? "" } })).body.news).toEqual({ earned: 10, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [] });
    });

    it("pours nothing for a purchase that was registered and reversed while the app was away", async () => {
      const member = await makeMember(t);
      const browser = await memberClient(t, member.row.id);
      const seen = (await browser.get<HomeDocument>("/me/home")).body.member.lastLedgerId ?? "";

      const lead = await makeStaff(t, { role: "store_lead" });
      const posted = await makePurchase(t, member.row.id, { amountCop: 60_000 });
      await withMemberLock(t.db, member.row.id, (trx, row) =>
        reversePurchase(trx, row, posted.purchase, { by: { id: lead.row.id, role: "store_lead", storeId: "calle-93" }, reason: "wrong_amount", now: t.clock.now() }),
      );
      const home = (await browser.get<HomeDocument>("/me/home", { query: { since: seen } })).body;
      expect(home.member.cerezas).toBe(100);
      expect(home.news).toEqual({ earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [] });

      // a purchase that stands, next to the reversal of an older one: the standing one is celebrated whole
      const kept = await makePurchase(t, member.row.id, { amountCop: 30_000 });
      const afterKept = (await browser.get<HomeDocument>("/me/home")).body.member.lastLedgerId ?? "";
      const newer = await makePurchase(t, member.row.id, { amountCop: 15_000 });
      await withMemberLock(t.db, member.row.id, (trx, row) =>
        reversePurchase(trx, row, kept.purchase, { by: { id: lead.row.id, role: "store_lead", storeId: "calle-93" }, reason: "duplicate", now: t.clock.now() }),
      );
      expect(newer.purchase.id).not.toBe(kept.purchase.id);
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: afterKept } })).body.news?.earned).toBe(15);
    });

    it("counts a redemption as something that happened, with nothing to pour", async () => {
      const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
      const browser = await memberClient(t, member.row.id);
      const seen = (await browser.get<HomeDocument>("/me/home")).body.member.lastLedgerId ?? "";
      await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: seen } })).body.news).toEqual({ earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [] });
    });

    it("refuses a `since` that is not a ledger id", async () => {
      const browser = await memberClient(t, (await makeMember(t)).row.id);
      for (const since of ["abc", "-1", "1.5", "9".repeat(30), "1 OR 1=1"]) {
        const res = await browser.get("/me/home", { query: { since } });
        expect(res.status, since).toBe(400);
        expect(res.error).toMatchObject({ code: "validation_failed", fields: { "query.since": "invalid" } });
      }
      // an id from the future is simply "nothing since"
      expect((await browser.get<HomeDocument>("/me/home", { query: { since: "999999999" } })).body.news).toBeNull();
    });
  });
});

describe("GET /me/ledger", () => {
  it("pages through the whole ledger, newest first, without repeating or skipping a row", async () => {
    const member = await makeMember(t, { cerezas: 10 });
    await adjust(member.row.id, [1, 2, 3, 4, 5, 6]);
    const browser = await memberClient(t, member.row.id);

    const seen: LedgerEntryView[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { status: number; body: Page<LedgerEntryView> } = await browser.get<Page<LedgerEntryView>>("/me/ledger", { query: { limit: "3", ...(cursor ? { cursor } : {}) } });
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(3);
      seen.push(...res.body.items);
      cursor = res.body.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen.map((row) => row.delta)).toEqual([6, 5, 4, 3, 2, 1, 10]);
    expect(seen.map((row) => row.balanceAfter)).toEqual([31, 25, 20, 16, 13, 11, 10]);
    expect(new Set(seen.map((row) => row.id)).size).toBe(7);
    // an adjustment's typed reason is staff eyes only: the member's row has no note
    expect(JSON.stringify(seen)).not.toContain("prueba");
  });

  it("continues where Home stopped: fifty rows there, the rest here", async () => {
    const member = await makeMember(t, { cerezas: 5 });
    await adjust(member.row.id, Array.from({ length: 54 }, () => 1));
    const browser = await memberClient(t, member.row.id);
    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.ledger).toHaveLength(50);
    expect(home.ledgerCursor).not.toBeNull();

    const rest = await browser.get<Page<LedgerEntryView>>("/me/ledger", { query: { cursor: home.ledgerCursor ?? "" } });
    expect(rest.body.items).toHaveLength(5);
    expect(rest.body.nextCursor).toBeNull();
    expect(rest.body.items.at(-1)).toMatchObject({ kind: "welcome", delta: 5 });
    const ids = [...home.ledger, ...rest.body.items].map((row) => BigInt(row.id));
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)));
    expect(new Set(ids).size).toBe(55);

    // the default page is fifty
    const first = await browser.get<Page<LedgerEntryView>>("/me/ledger");
    expect(first.body.items).toHaveLength(50);
    expect(first.body.nextCursor).toBe(home.ledgerCursor);
  });

  it("is the member's own ledger only", async () => {
    const one = await makeMember(t, { cerezas: 70 });
    const two = await makeMember(t, { cerezas: 90 });
    await makePurchase(t, one.row.id);
    const res = await (await memberClient(t, two.row.id)).get<Page<LedgerEntryView>>("/me/ledger");
    expect(res.body.items.map((row) => [row.kind, row.delta])).toEqual([["welcome", 90]]);
  });

  it("refuses a cursor that is not ours and a limit out of range", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    const notId = Buffer.from(JSON.stringify(["1; DROP TABLE members"]), "utf8").toString("base64url");
    for (const cursor of ["%%%", "abc", notId, Buffer.from(JSON.stringify([1, 2]), "utf8").toString("base64url")]) {
      const res = await browser.get("/me/ledger", { query: { cursor } });
      expect(res.status, cursor).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { "query.cursor": "invalid" } });
    }
    for (const limit of ["0", "201", "x"]) {
      const res = await browser.get("/me/ledger", { query: { limit } });
      expect(res.status, limit).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
  });
});

describe("GET /me/counter-token", () => {
  it("is a fresh signed QR for this member, valid two minutes, to be refreshed every minute", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const res = await browser.get<CounterTokenResponse>("/me/counter-token");
    expect(res.status).toBe(200);
    expect(res.body.token.startsWith(COUNTER_TOKEN_PREFIX)).toBe(true);
    expect(res.body.token).toMatch(/^LBT1\.[A-Z2-7]+$/);
    expect(res.body.refreshAfterSeconds).toBe(COUNTER_TOKEN_REFRESH_SECONDS);
    const lifetime = Date.parse(res.body.expiresAt) - t.clock.now().getTime();
    expect(lifetime).toBeGreaterThan((COUNTER_TOKEN_SECONDS - 5) * 1000);
    expect(lifetime).toBeLessThanOrEqual(COUNTER_TOKEN_SECONDS * 1000);

    // the counter reads it back to this member, and to nobody once it is two minutes old
    expect(t.ctx.tokens.verifyCounterToken(res.body.token, t.clock.now()).memberId).toBe(member.row.id);
    expect(() => t.ctx.tokens.verifyCounterToken(res.body.token, new Date(t.clock.now().getTime() + (COUNTER_TOKEN_SECONDS + 1) * 1000))).toThrow();

    // it carries no cedula and no name, and each member's is their own
    expect(res.text).not.toContain(member.cedula);
    const other = await (await memberClient(t, (await makeMember(t)).row.id)).get<CounterTokenResponse>("/me/counter-token");
    expect(other.body.token).not.toBe(res.body.token);

    // a minute later the app asks again and gets one that lives longer
    t.clock.advance(60_000);
    const refreshed = await browser.get<CounterTokenResponse>("/me/counter-token");
    expect(refreshed.body.token).not.toBe(res.body.token);
    expect(Date.parse(refreshed.body.expiresAt)).toBeGreaterThan(Date.parse(res.body.expiresAt));
  });

  it("needs a session", async () => {
    expect((await t.client().get("/me/counter-token")).status).toBe(401);
  });
});
