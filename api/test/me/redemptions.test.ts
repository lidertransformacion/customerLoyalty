import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CreateRedemptionResponse, HomeDocument, MemberSessionResponse } from "@/src/contract/api";
import { REDEMPTION_HOLD_MINUTES } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { consumeRedemption } from "../../src/domain/redemptions";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, makeStaff, memberClient, setFlag } from "../helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "redeem", true);
});

const MINUTE = 60_000;

async function ledgerOf(memberId: string) {
  return t.db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", memberId).orderBy("id").execute();
}

async function balanceOf(memberId: string): Promise<number> {
  return (await t.db.selectFrom("members").select("cerezas").where("id", "=", memberId).executeTakeFirstOrThrow()).cerezas;
}

async function redemptionsOf(memberId: string) {
  return t.db.selectFrom("redemptions").selectAll().where("member_id", "=", memberId).orderBy("created_at").execute();
}

describe("POST /me/redemptions", () => {
  it("holds the cerezas of a reward for ten minutes", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 320 });
    const browser = await memberClient(t, member.row.id);
    const res = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(res.status).toBe(201);
    const { redemption, member: view } = res.body;
    expect(redemption).toMatchObject({ rewardId: "invite", cost: 150, status: "held", consumedAt: null, consumedStoreId: null });
    expect(Date.parse(redemption.expiresAt) - Date.parse(redemption.createdAt)).toBe(REDEMPTION_HOLD_MINUTES * MINUTE);
    // the cerezas left the balance at once: they cannot be spent twice
    expect(view).toMatchObject({ cerezas: 170, activeRedemptionId: redemption.id });

    const ledger = await ledgerOf(member.row.id);
    expect(ledger.at(-1)).toMatchObject({ kind: "redemption", delta: -150, balance_after: 170, source_type: "redemption", source_id: redemption.id, redemption_id: redemption.id });

    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "redemption.held").where("target_id", "=", redemption.id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "member", actor_id: member.row.id, target_type: "redemption" });
    expect(audit[0]?.details).toMatchObject({ memberId: member.row.id, rewardId: "invite", cost: 150 });
  });

  it("the same Idempotency-Key again returns the first hold and takes nothing more", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 320 });
    const browser = await memberClient(t, member.row.id);
    const key = crypto.randomUUID();
    const first = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key });
    const again = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key.toUpperCase() });
    expect(again.status).toBe(201);
    expect(again.body.redemption).toEqual(first.body.redemption);
    expect(again.body.member.cerezas).toBe(170);
    expect(await redemptionsOf(member.row.id)).toHaveLength(1);
    expect((await ledgerOf(member.row.id)).filter((row) => row.kind === "redemption")).toHaveLength(1);
    expect(await t.db.selectFrom("audit_log").select("id").where("action", "=", "redemption.held").where("target_id", "=", first.body.redemption.id).execute()).toHaveLength(1);

    // the replay still answers after the hold was handed back: it reports what became of it
    await browser.delete(`/me/redemptions/${first.body.redemption.id}`);
    const later = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key });
    expect(later.body.redemption).toMatchObject({ id: first.body.redemption.id, status: "released" });
    expect(await balanceOf(member.row.id)).toBe(320);
  });

  it("refuses the same key for another reward, or in another member's hands", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 600 });
    const browser = await memberClient(t, member.row.id);
    const key = crypto.randomUUID();
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key })).status).toBe(201);

    const otherReward = await browser.post("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: key });
    expect(otherReward.status).toBe(409);
    expect(otherReward.error?.code).toBe("idempotency_key_reused");

    const other = await makeMember(t, { verificationLevel: 1, cerezas: 600 });
    const stolen = await (await memberClient(t, other.row.id)).post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key });
    expect(stolen.status).toBe(409);
    expect(stolen.error?.code).toBe("idempotency_key_reused");
    expect(stolen.text).not.toContain(member.row.id);
    expect(await balanceOf(other.row.id)).toBe(600);
  });

  it("only one reward waits at a time", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 600 });
    const browser = await memberClient(t, member.row.id);
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).status).toBe(201);
    const second = await browser.post("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(second.status).toBe(409);
    expect(second.error?.code).toBe("redemption_already_active");
    expect(await balanceOf(member.row.id)).toBe(450);
    expect(await redemptionsOf(member.row.id)).toHaveLength(1);
  });

  it("the first redemption waits for the cedula to be seen at the counter", async () => {
    const member = await makeMember(t, { verificationLevel: 0, cerezas: 600 });
    const browser = await memberClient(t, member.row.id);
    for (const rewardId of ["invite", "cappuccino"]) {
      const res = await browser.post("/me/redemptions", { rewardId }, { idempotencyKey: true });
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "verification_required", details: { requiredLevel: 1, currentLevel: 0 } });
    }
    expect(await balanceOf(member.row.id)).toBe(600);
    expect(await redemptionsOf(member.row.id)).toHaveLength(0);

    // seen at the counter: the same request goes through
    await t.db.updateTable("members").set({ verification_level: 1, id_seen_at: t.clock.now() }).where("id", "=", member.row.id).execute();
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).status).toBe(201);
  });

  it("a reward above 300 cerezas waits for identity verification, whatever the balance", async () => {
    const seen = await makeMember(t, { verificationLevel: 1, cerezas: 1500 });
    const res = await (await memberClient(t, seen.row.id)).post("/me/redemptions", { rewardId: "bagPaz" }, { idempotencyKey: true });
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "verification_required", details: { requiredLevel: 2, currentLevel: 1 } });
    expect(await balanceOf(seen.row.id)).toBe(1500);

    const verified = await makeMember(t, { verificationLevel: 2, cerezas: 1500 });
    const ok = await (await memberClient(t, verified.row.id)).post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "bagPaz" }, { idempotencyKey: true });
    expect(ok.status).toBe(201);
    expect(ok.body.member.cerezas).toBe(500);
  });

  it("refuses 409 insufficient_cerezas with what is missing, and holds nothing", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 280 });
    const browser = await memberClient(t, member.row.id);
    const res = await browser.post("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(res.status).toBe(409);
    expect(res.error).toMatchObject({ code: "insufficient_cerezas", details: { missing: 20 } });
    expect(await balanceOf(member.row.id)).toBe(280);
    expect(await redemptionsOf(member.row.id)).toHaveLength(0);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.activeRedemptionId).toBeNull();
    // what they can afford still works afterwards
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).status).toBe(201);
  });

  it("rests while redemptions are frozen after a counter reset", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const until = new Date(t.clock.now().getTime() + 5 * 60 * MINUTE);
    await t.db.updateTable("members").set({ redemptions_frozen_until: until }).where("id", "=", member.row.id).execute();
    const browser = await memberClient(t, member.row.id);
    const res = await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "redemptions_frozen", details: { until: until.toISOString() } });
    expect((await browser.get<MemberSessionResponse>("/me")).body.member).toMatchObject({ canRedeem: false, redemptionsFrozenUntil: until.toISOString() });
    t.clock.advance(5 * 60 * MINUTE + 1000);
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).status).toBe(201);
  });

  it("refuses a reward that does not exist, and a balance sent by the browser", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    for (const body of [{ rewardId: "latte" }, { rewardId: 300 }, {}, { rewardId: "invite", cost: 1 }, { rewardId: "invite", cerezas: 99_999 }]) {
      const res = await browser.post("/me/redemptions", body, { idempotencyKey: true });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    expect(await balanceOf(member.row.id)).toBe(300);
  });

  it("is closed by the redeem flag, and a suspended member is told so at the door", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    await setFlag(t, "redeem", false);
    const off = await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(off.error).toMatchObject({ code: "feature_off", details: { flag: "redeem" } });
    await setFlag(t, "redeem", true);

    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", member.row.id).execute();
    const suspended = await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(suspended.status).toBe(403);
    expect(suspended.error?.code).toBe("account_suspended");
    expect(await balanceOf(member.row.id)).toBe(300);
  });

  it("a hold that ran out gives way to a new one, with its cerezas back first", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    const first = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(first.body.member.cerezas).toBe(0);

    t.clock.advance(REDEMPTION_HOLD_MINUTES * MINUTE - 1000);
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).error?.code).toBe("redemption_already_active");

    t.clock.advance(2000);
    const second = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(second.status).toBe(201);
    expect(second.body.redemption.id).not.toBe(first.body.redemption.id);
    expect(second.body.member).toMatchObject({ cerezas: 0, activeRedemptionId: second.body.redemption.id });
    expect((await redemptionsOf(member.row.id)).map((row) => row.status)).toEqual(["expired", "held"]);
    expect((await ledgerOf(member.row.id)).map((row) => [row.kind, row.delta])).toEqual([
      ["welcome", 300],
      ["redemption", -300],
      ["redemption_release", 300],
      ["redemption", -300],
    ]);
  });

  it("the cerezas of a stale hold come back even when the new request is refused", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 200 });
    const browser = await memberClient(t, member.row.id);
    await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    t.clock.advance(REDEMPTION_HOLD_MINUTES * MINUTE + 1000);
    // 200 are not enough for a cappuccino; the refusal must not undo the expiry
    const refused = await browser.post("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    expect(refused.error).toMatchObject({ code: "insufficient_cerezas", details: { missing: 100 } });
    expect(await balanceOf(member.row.id)).toBe(200);
    expect((await redemptionsOf(member.row.id)).map((row) => row.status)).toEqual(["expired"]);
  });

  describe("at the same instant", () => {
    it("several requests for a reward with different keys: one hold, the cerezas taken once", async () => {
      const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
      const browser = await memberClient(t, member.row.id);
      const answers = await Promise.all(
        Array.from({ length: 6 }, () => browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })),
      );
      expect(answers.filter((answer) => answer.status === 201)).toHaveLength(1);
      for (const answer of answers.filter((item) => item.status !== 201)) {
        expect(answer.status).toBe(409);
        expect(answer.error?.code).toBe("redemption_already_active");
      }
      expect(await balanceOf(member.row.id)).toBe(150);
      expect((await redemptionsOf(member.row.id)).filter((row) => row.status === "held")).toHaveLength(1);
      expect((await ledgerOf(member.row.id)).filter((row) => row.kind === "redemption")).toHaveLength(1);
    });

    it("the same request sent several times with one key: one hold, the same answer for all", async () => {
      const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
      const browser = await memberClient(t, member.row.id);
      const key = crypto.randomUUID();
      const answers = await Promise.all(
        Array.from({ length: 6 }, () => browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: key })),
      );
      for (const answer of answers) expect(answer.status).toBe(201);
      expect(new Set(answers.map((answer) => answer.body.redemption.id)).size).toBe(1);
      expect(await balanceOf(member.row.id)).toBe(0);
      expect(await redemptionsOf(member.row.id)).toHaveLength(1);
      expect((await ledgerOf(member.row.id)).filter((row) => row.kind === "redemption")).toHaveLength(1);
    });

    it("two phones spending the last cerezas on different rewards: the balance never goes below zero", async () => {
      const member = await makeMember(t, { verificationLevel: 1, cerezas: 310 });
      const one = await memberClient(t, member.row.id);
      const two = await memberClient(t, member.row.id);
      const answers = await Promise.all([
        one.post("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true }),
        two.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true }),
      ]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
      const balance = await balanceOf(member.row.id);
      expect([10, 160]).toContain(balance);
      const ledger = await ledgerOf(member.row.id);
      expect(ledger.at(-1)?.balance_after).toBe(balance);
    });
  });
});

describe("DELETE /me/redemptions/:id", () => {
  it("gives the cerezas back and frees the member to hold again", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    const held = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });

    const res = await browser.delete<CreateRedemptionResponse>(`/me/redemptions/${held.body.redemption.id}`);
    expect(res.status).toBe(200);
    expect(res.body.redemption).toMatchObject({ id: held.body.redemption.id, status: "released", consumedAt: null });
    expect(res.body.member).toMatchObject({ cerezas: 300, activeRedemptionId: null });
    expect((await ledgerOf(member.row.id)).map((row) => [row.kind, row.delta, row.balance_after])).toEqual([
      ["welcome", 300, 300],
      ["redemption", -300, 0],
      ["redemption_release", 300, 300],
    ]);
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "redemption.released").where("target_id", "=", held.body.redemption.id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toMatchObject({ memberId: member.row.id, rewardId: "cappuccino", cost: 300 });

    expect((await browser.get<HomeDocument>("/me/home")).body.activeRedemption).toBeNull();
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).status).toBe(201);
  });

  it("works once: what was released, handed over or ran out is 409 redemption_not_active", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 900 });
    const browser = await memberClient(t, member.row.id);

    const released = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect((await browser.delete(`/me/redemptions/${released.body.redemption.id}`)).status).toBe(200);
    const again = await browser.delete(`/me/redemptions/${released.body.redemption.id}`);
    expect(again.status).toBe(409);
    expect(again.error?.code).toBe("redemption_not_active");
    expect(await balanceOf(member.row.id)).toBe(900);

    // handed over at the counter: there is nothing to give back
    const consumed = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const cashier = await makeStaff(t, { role: "cashier" });
    await withMemberLock(t.db, member.row.id, (trx) => consumeRedemption(trx, member.row.id, consumed.id, { staffId: cashier.row.id, storeId: "calle-93", now: t.clock.now() }));
    expect((await browser.delete(`/me/redemptions/${consumed.id}`)).error?.code).toBe("redemption_not_active");
    expect(await balanceOf(member.row.id)).toBe(750);

    // ran out: the cerezas are back by the expiry, not by the cancel. The next business day: the
    // reward handed over above used up today's allowance (MEMBER_DAILY_REDEMPTIONS, rule version 2)
    t.clock.advance(24 * 60 * MINUTE);
    const stale = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    t.clock.advance(REDEMPTION_HOLD_MINUTES * MINUTE + 1000);
    const late = await browser.delete(`/me/redemptions/${stale.body.redemption.id}`);
    expect(late.status).toBe(409);
    expect(late.error?.code).toBe("redemption_not_active");
    expect(await balanceOf(member.row.id)).toBe(750);
    expect((await redemptionsOf(member.row.id)).map((row) => row.status)).toEqual(["released", "consumed", "expired"]);
    expect((await ledgerOf(member.row.id)).filter((row) => row.kind === "redemption_release")).toHaveLength(2);
  });

  it("somebody else's redemption is not found, exactly like one that never existed", async () => {
    const owner = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const hold = await makeHeldRedemption(t, owner.row.id, { rewardId: "invite" });
    const other = await memberClient(t, (await makeMember(t, { verificationLevel: 1, cerezas: 300 })).row.id);

    const theirs = await other.delete(`/me/redemptions/${hold.id}`);
    const nobodys = await other.delete(`/me/redemptions/${crypto.randomUUID()}`);
    expect(theirs.status).toBe(404);
    expect(theirs.error?.code).toBe("not_found");
    expect(nobodys.status).toBe(404);
    expect(theirs.error?.message).toBe(nobodys.error?.message);
    // the owner's hold stands
    expect(await balanceOf(owner.row.id)).toBe(150);
    expect((await redemptionsOf(owner.row.id))[0]?.status).toBe("held");

    expect((await other.delete("/me/redemptions/not-a-uuid")).error).toMatchObject({ code: "validation_failed", fields: { "params.id": "invalid" } });
    expect((await t.client().delete(`/me/redemptions/${hold.id}`)).status).toBe(401);
  });

  it("stays open while the redeem flag is off: cerezas on hold must always be able to come back", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    const held = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    await setFlag(t, "redeem", false);
    const res = await browser.delete<CreateRedemptionResponse>(`/me/redemptions/${held.body.redemption.id}`);
    expect(res.status).toBe(200);
    expect(res.body.member.cerezas).toBe(300);
  });

  it("cancelling twice at once gives the cerezas back once", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    const held = await browser.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "cappuccino" }, { idempotencyKey: true });
    const answers = await Promise.all([1, 2, 3, 4].map(() => browser.delete(`/me/redemptions/${held.body.redemption.id}`)));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    for (const answer of answers.filter((item) => item.status !== 200)) expect(answer.error?.code).toBe("redemption_not_active");
    expect(await balanceOf(member.row.id)).toBe(300);
    expect((await ledgerOf(member.row.id)).filter((row) => row.kind === "redemption_release")).toHaveLength(1);
  });

  it("a cancel racing the counter handing the reward over: one of them wins, never both", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const browser = await memberClient(t, member.row.id);
    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "cappuccino" });
    const cashier = await makeStaff(t, { role: "cashier" });
    const [cancel, consume] = await Promise.allSettled([
      browser.delete(`/me/redemptions/${hold.id}`),
      withMemberLock(t.db, member.row.id, (trx) => consumeRedemption(trx, member.row.id, hold.id, { staffId: cashier.row.id, storeId: "calle-93", now: t.clock.now() })),
    ]);
    const cancelled = cancel.status === "fulfilled" && cancel.value.status === 200;
    const handedOver = consume.status === "fulfilled";
    expect(cancelled !== handedOver).toBe(true);
    const row = (await redemptionsOf(member.row.id))[0];
    expect(row?.status).toBe(cancelled ? "released" : "consumed");
    // released: the cerezas are back. Handed over: they are spent. Never a third thing.
    expect(await balanceOf(member.row.id)).toBe(cancelled ? 300 : 0);
  });
});
