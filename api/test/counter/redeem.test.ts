import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CounterRedeemResponse, CounterSearchResponse, ResolveMemberResponse } from "@/src/contract/api";
import { MEMBER_DAILY_REDEMPTIONS, PRESENCE_MINUTES } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { voidRedemption } from "../../src/domain/redemptions";
import { createTestApp, type TestApp } from "../helpers/app";
import {
  makeContact,
  makeCounterRedemption,
  makeHeldRedemption,
  makeMember,
  makePilotStore,
  makePresenceRef,
  makeStaff,
  memberClient,
  setFlag,
  staffClient,
} from "../helpers/factories";
import { again, auditText, audits, DAY, memberRow, MINUTE, randomTag, refFor, standAtNoon, till, type Till } from "./helpers";

/**
 * A redemption started at the till: the QR read with `purpose: "redeem"` mints a presenceRef, and
 * `POST /counter/redemptions` spends it. One code, one reward; one delivered redemption a day.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
});

afterEach(async () => {
  t.clock.reset();
  await setFlag(t, "redeem", true);
  await setFlag(t, "counter_redeem", true);
});
afterAll(() => t.close());

function qrOf(memberId: string): string {
  return t.ctx.tokens.issueCounterToken(memberId, t.clock.now()).token;
}

function resolve(who: Till, body: Record<string, unknown>) {
  return who.client.post<ResolveMemberResponse>("/counter/members/resolve", body);
}

async function presenceFor(who: Till, token: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await resolve(who, { token, purpose: "redeem", ...extra });
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  expect(res.body.presenceRef).toMatch(/^LBP1\./);
  return res.body.presenceRef ?? "";
}

function redeem(who: Till, presenceRef: string, rewardId = "cappuccino", key: string | true = true) {
  return who.client.post<CounterRedeemResponse>("/counter/redemptions", { presenceRef, rewardId }, { idempotencyKey: key });
}

/** A member who can take a cappuccino: verified once, with the cerezas. */
function redeemer(options: { cerezas?: number; name?: string } = {}) {
  return makeMember(t, { verificationLevel: 1, cerezas: options.cerezas ?? 1000, ...(options.name ? { name: options.name } : {}) });
}

/** Moves the clock to the next time Bogotá reads `hh:mm` (UTC-5, no summer time). */
function standAtBogota(hours: number, minutes: number): void {
  const now = t.clock.now();
  const target = new Date(now);
  target.setUTCHours((hours + 5) % 24, minutes, 0, 0);
  if (target.getTime() <= now.getTime()) target.setUTCDate(target.getUTCDate() + 1);
  t.clock.advance(target.getTime() - now.getTime());
}

describe("the presence: only a QR read for a redemption mints one", () => {
  it("a resolve without `purpose: redeem` returns no presenceRef, and a typed cedula never does", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const plain = await resolve(cashier, { token: qrOf(member.row.id) });
    expect(plain.status).toBe(200);
    expect(plain.body.presenceRef).toBeUndefined();
    expect(plain.body.presenceExpiresAt).toBeUndefined();
    const identify = await resolve(cashier, { token: qrOf(member.row.id), purpose: "identify" });
    expect(identify.body.presenceRef).toBeUndefined();

    const typed = await resolve(cashier, { cedula: member.cedula });
    expect(typed.status).toBe(200);
    expect(typed.body.presenceRef).toBeUndefined();
    const typedRedeem = await resolve(cashier, { cedula: member.cedula, purpose: "redeem" });
    expect(typedRedeem.status).toBe(400);
    expect(typedRedeem.error).toMatchObject({ code: "validation_failed", fields: { purpose: "unknown" } });
  });

  it(`with \`purpose: redeem\`: a presenceRef of ${PRESENCE_MINUTES} minutes beside the usual answer, and the audit says so`, async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const res = await resolve(cashier, { token: qrOf(member.row.id), purpose: "redeem", input: "keyboard" });
    expect(res.status).toBe(200);
    expect(res.body.memberRef).toMatch(/^LBR1\./);
    expect(new Date(res.body.presenceExpiresAt ?? 0).getTime() - t.clock.now().getTime()).toBeGreaterThan((PRESENCE_MINUTES - 0.1) * MINUTE);
    expect(res.body.member).toMatchObject({ redeemedToday: 0, cerezas: 1000 });
    expect(res.body.member.rewards?.find((reward) => reward.id === "cappuccino")).toMatchObject({ available: true, blockedBy: null });
    const [row] = (await audits(t, "counter.member_resolved", { targetId: member.row.id })).slice(-1);
    expect(row?.details).toEqual({ identifiedBy: "qr", found: true, purpose: "redeem", via: "scan", input: "keyboard" });
  });

  it("with `counter_redeem` or `redeem` off: 403 feature_off, and identifying still works", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    for (const flag of ["counter_redeem", "redeem"] as const) {
      await setFlag(t, flag, false);
      const res = await resolve(cashier, { token: qrOf(member.row.id), purpose: "redeem" });
      expect(res.status, flag).toBe(403);
      expect(res.error?.code, flag).toBe("feature_off");
      expect((await resolve(cashier, { token: qrOf(member.row.id) })).status, flag).toBe(200);
      await setFlag(t, flag, true);
    }
  });

  it("the QR of another member than the one expected is 422 presence_mismatch, audited against the expected one", async () => {
    const cashier = await till(t);
    const expected = await redeemer();
    const somebodyElse = await redeemer();
    const candidate = (await cashier.client.post<CounterSearchResponse>("/counter/members/search", { email: (await makeContact(t, expected.row.id)).value })).body.items[0]?.candidateRef;
    const onScreen = refFor(t, cashier, expected.row.id, "cedula");

    for (const [expect_, via] of [[candidate, "email"], [onScreen, "cedula"]] as const) {
      const res = await resolve(cashier, { token: qrOf(somebodyElse.row.id), purpose: "redeem", expect: expect_ });
      expect(res.status).toBe(422);
      expect(res.error?.code).toBe("presence_mismatch");
      expect(res.text).not.toContain("LBP1.");
      const [row] = (await audits(t, "counter.member_resolved", { targetId: expected.row.id })).slice(-1);
      expect(row?.details).toEqual({ identifiedBy: "qr", found: true, matched: false, purpose: "redeem", via, input: "camera" });
    }
    // nothing was said about the member whose code it was
    expect(await audits(t, "counter.member_resolved", { targetId: somebodyElse.row.id })).toHaveLength(0);
  });

  it("an `expect` that is not ours is 400 member_ref_invalid", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    for (const expect_ of ["LBC1.AAAA", "LBR1.AAAA", "LBP1.AAAA", "cualquier cosa"]) {
      const res = await resolve(cashier, { token: qrOf(member.row.id), purpose: "redeem", expect: expect_ });
      expect(res.status, expect_).toBe(400);
      expect(res.error?.code, expect_).toBe("member_ref_invalid");
    }
  });
});

describe("redeeming at the till, the whole way", () => {
  it("found by name: search, candidateRef, the QR read for redeem, a cappuccino", async () => {
    standAtNoon(t);
    const cashier = await till(t);
    const tag = randomTag();
    const member = await redeemer({ name: `Laura ${tag} Gómez`, cerezas: 420 });
    const hit = (await cashier.client.post<CounterSearchResponse>("/counter/members/search", { name: `laura ${tag}` })).body.items[0];
    const presenceRef = await presenceFor(cashier, qrOf(member.row.id), { expect: hit?.candidateRef });

    const res = await redeem(cashier, presenceRef, "cappuccino");
    expect(res.status).toBe(201);
    expect(res.body.redemption).toMatchObject({ rewardId: "cappuccino", cost: 300, status: "consumed", consumedStoreId: "calle-93", initiatedBy: "counter", voidedAt: null });
    expect(res.body.member).toMatchObject({ firstName: "Laura", cerezas: 120, redeemedToday: 1, activeRedemption: null });
    // the cashier who handed it over never voids it
    expect(res.body).toMatchObject({ voidable: false, voidableUntil: null });

    const row = await t.db.selectFrom("redemptions").selectAll().where("id", "=", res.body.redemption.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ initiated_by: "counter", presence_input: "camera", consumed_by: cashier.id, value_cop: 12_500, cost_cop: null, voided_at: null });
    expect(row.presence_proof).toHaveLength(16);
    expect(row.expires_at.getTime()).toBeGreaterThan(row.created_at.getTime());
    const ledger = await t.db.selectFrom("cereza_ledger").selectAll().where("redemption_id", "=", row.id).execute();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "redemption", delta: -300, store_id: "calle-93", balance_after: 120 });

    const [audit] = await audits(t, "redemption.counter_redeemed", { targetId: row.id });
    expect(audit).toMatchObject({ actor_id: cashier.id, actor_role: "cashier", store_id: "calle-93" });
    expect(audit?.details).toEqual({ memberId: member.row.id, rewardId: "cappuccino", cost: 300, valueCop: 12_500, via: "name", input: "camera" });
  });

  it("found by email: the same, with `via: email`", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const email = (await makeContact(t, member.row.id)).value;
    const hit = (await cashier.client.post<CounterSearchResponse>("/counter/members/search", { email })).body.items[0];
    const res = await redeem(cashier, await presenceFor(cashier, qrOf(member.row.id), { expect: hit?.candidateRef }), "invite");
    expect(res.status).toBe(201);
    const [audit] = await audits(t, "redemption.counter_redeemed", { targetId: res.body.redemption.id });
    expect(audit?.details).toMatchObject({ rewardId: "invite", via: "email" });
  });

  it("found by typed cedula: the cedula earns, only the QR read for redeem spends (`expect` is the memberRef on screen)", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const typed = await resolve(cashier, { cedula: member.cedula });
    expect(typed.body.identifiedBy).toBe("cedula");
    const res = await redeem(cashier, await presenceFor(cashier, qrOf(member.row.id), { expect: typed.body.memberRef, input: "keyboard" }));
    expect(res.status).toBe(201);
    const [audit] = await audits(t, "redemption.counter_redeemed", { targetId: res.body.redemption.id });
    expect(audit?.details).toMatchObject({ via: "cedula", input: "keyboard" });
    const row = await t.db.selectFrom("redemptions").select("presence_input").where("id", "=", res.body.redemption.id).executeTakeFirstOrThrow();
    expect(row.presence_input).toBe("keyboard");
    expect(await auditText(t)).not.toContain(member.cedula);
  });

  it("a lead and an admin may redeem too", async () => {
    for (const role of ["store_lead", "admin"] as const) {
      const who = await till(t, role);
      const member = await redeemer();
      expect((await redeem(who, await presenceFor(who, qrOf(member.row.id)), "invite")).status, role).toBe(201);
    }
  });
});

describe("one code, one reward: the screenshot does not pay twice", () => {
  it("the same QR read twice: the second presence is refused (daily cap the same day, presence_used the next); a code issued one second later works", async () => {
    standAtBogota(23, 58);
    const cashier = await till(t);
    const member = await redeemer();
    const token = qrOf(member.row.id);
    const first = await presenceFor(cashier, token);
    // the screenshot is read a few seconds later: another presence, the same code inside
    t.clock.advance(5_000);
    const second = await presenceFor(cashier, token);
    expect(second).not.toBe(first);

    expect((await redeem(cashier, first, "invite")).status).toBe(201);
    const sameDay = await redeem(cashier, second, "invite");
    expect(sameDay.status).toBe(429);
    expect(sameDay.error?.code).toBe("redemption_daily_limit");

    // past midnight in Bogotá: the day's allowance is new, the code is not
    t.clock.advance(2 * MINUTE + 25_000);
    const nextDay = await redeem(cashier, second, "invite");
    expect(nextDay.status).toBe(409);
    expect(nextDay.error?.code).toBe("presence_used");

    const fresh = t.ctx.tokens.issueCounterToken(member.row.id, new Date(t.clock.now().getTime() + 1000)).token;
    expect(fresh).not.toBe(token);
    expect((await redeem(cashier, await presenceFor(cashier, fresh), "invite")).status).toBe(201);
    expect(await t.db.selectFrom("redemptions").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(2);
  });

  it("a code already used by another redemption (any member, any day) is 409 presence_used", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const token = qrOf(member.row.id);
    const proof = t.ctx.tokens.verifyCounterToken(token, t.clock.now()).proof;
    await makeCounterRedemption(t, member.row.id, { proof, at: new Date(t.clock.now().getTime() - 2 * DAY) });
    const res = await redeem(cashier, await presenceFor(cashier, token), "invite");
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("presence_used");
  });
});

describe("the presenceRef itself", () => {
  it(`${PRESENCE_MINUTES} minutes after the read: 410 presence_expired, and nothing moved`, async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const presenceRef = await presenceFor(cashier, qrOf(member.row.id));
    t.clock.advance(PRESENCE_MINUTES * MINUTE);
    const res = await redeem(cashier, presenceRef);
    expect(res.status).toBe(410);
    expect(res.error?.code).toBe("presence_expired");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(1000);
  });

  it("minted for another cashier, or at another store: 400 presence_invalid", async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const member = await redeemer();
    const presenceRef = await presenceFor(cashier, qrOf(member.row.id));

    const stolen = await redeem(colleague, presenceRef);
    expect(stolen.status).toBe(400);
    expect(stolen.error?.code).toBe("presence_invalid");

    // the same person, now working at the other house
    const roaming = await makeStaff(t, { role: "cashier", storeIds: ["calle-93", "zona-g"] });
    const atCalle93: Till = { staff: roaming, id: roaming.row.id, storeId: "calle-93", client: await staffClient(t, roaming.row.id, "calle-93") };
    const atZonaG: Till = { staff: roaming, id: roaming.row.id, storeId: "zona-g", client: await staffClient(t, roaming.row.id, "zona-g") };
    const minted = await presenceFor(atCalle93, qrOf(member.row.id));
    const elsewhere = await redeem(atZonaG, minted);
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.error?.code).toBe("presence_invalid");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(1000);
  });

  it("altered or not one of ours: 400 presence_invalid; a memberRef or candidateRef is not a presence", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const presenceRef = await presenceFor(cashier, qrOf(member.row.id));
    const tampered = presenceRef.slice(0, -2) + (presenceRef.endsWith("A") ? "BB" : "AA");
    for (const ref of [tampered, refFor(t, cashier, member.row.id), "LBP1.", "nada"]) {
      const res = await redeem(cashier, ref);
      expect(res.status).toBe(400);
      expect(res.error?.code).toBe("presence_invalid");
    }
  });
});

describe("retries", () => {
  it("the same Idempotency-Key returns the first answer, also after the presence ran out; nothing moves twice", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const presenceRef = await presenceFor(cashier, qrOf(member.row.id));
    const key = crypto.randomUUID();
    const first = await redeem(cashier, presenceRef, "cappuccino", key);
    expect(first.status).toBe(201);
    t.clock.advance((PRESENCE_MINUTES + 1) * MINUTE);
    const again = await redeem(cashier, presenceRef, "cappuccino", key);
    expect(again.status).toBe(201);
    expect(again.body.redemption).toEqual(first.body.redemption);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(700);
    expect(await audits(t, "redemption.counter_redeemed", { targetId: first.body.redemption.id })).toHaveLength(1);

    const otherReward = await redeem(cashier, presenceRef, "invite", key);
    expect(otherReward.status).toBe(409);
    expect(otherReward.error?.code).toBe("idempotency_key_reused");
  });

  it("without an Idempotency-Key: 400", async () => {
    const cashier = await till(t);
    const member = await redeemer();
    const res = await cashier.client.post("/counter/redemptions", { presenceRef: makePresenceRef(t, { memberId: member.row.id, staffId: cashier.id }), rewardId: "invite" });
    expect(res.status).toBe(400);
  });
});

describe("the rules of a redemption, at the till", () => {
  async function attempt(member: { row: { id: string } }, rewardId = "invite", who?: Till) {
    const cashier = who ?? (await till(t));
    return redeem(cashier, makePresenceRef(t, { memberId: member.row.id, staffId: cashier.id }), rewardId);
  }

  it("0016: level 0 takes the small rewards; bagPaz is 403 verification_required until the cedula is seen (level 1)", async () => {
    const unseen = await makeMember(t, { verificationLevel: 0, cerezas: 2000 });
    const res = await attempt(unseen, "bagPaz");
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "verification_required", details: { requiredLevel: 1, currentLevel: 0 } });
    expect((await attempt(unseen)).status).toBe(201);
    const seen = await redeemer({ cerezas: 2000 });
    expect((await attempt(seen, "bagPaz")).status).toBe(201);
  });

  it("frozen after a counter reset: 403 redemptions_frozen; suspended: 403 account_suspended", async () => {
    const frozen = await redeemer();
    await t.db.updateTable("members").set({ redemptions_frozen_until: new Date(t.clock.now().getTime() + DAY) }).where("id", "=", frozen.row.id).execute();
    expect((await attempt(frozen)).error?.code).toBe("redemptions_frozen");
    const suspended = await makeMember(t, { verificationLevel: 1, cerezas: 300, status: "suspended" });
    expect((await attempt(suspended)).error?.code).toBe("account_suspended");
  });

  it("an unknown reward is 400 validation_failed { rewardId }", async () => {
    const res = await attempt(await redeemer(), "espresso");
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { rewardId: "invalid" } });
  });

  it("a reward held in the app is waiting: 409 redemption_already_active (hand that one over)", async () => {
    const member = await redeemer();
    await makeHeldRedemption(t, member.row.id);
    const res = await attempt(member);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("redemption_already_active");
  });

  it("too few cerezas: 409 insufficient_cerezas with what is missing; nothing is written", async () => {
    const member = await redeemer({ cerezas: 260 });
    const res = await attempt(member, "cappuccino");
    expect(res.status).toBe(409);
    expect(res.error).toMatchObject({ code: "insufficient_cerezas", details: { missing: 40 } });
    expect(await t.db.selectFrom("redemptions").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("`counter_redeem` off closes the route; `redeem` off closes it too", async () => {
    const member = await redeemer();
    for (const flag of ["counter_redeem", "redeem"] as const) {
      await setFlag(t, flag, false);
      const res = await attempt(member);
      expect(res.status, flag).toBe(403);
      expect(res.error?.code, flag).toBe("feature_off");
      await setFlag(t, flag, true);
    }
  });

  it("a cashier never redeems on the account with their own cedula, and never hands over their own reward", async () => {
    const member = await redeemer();
    const staffRow = await makeStaff(t, { role: "cashier", cedula: member.cedula });
    const self: Till = { staff: staffRow, id: staffRow.row.id, storeId: "calle-93", client: await staffClient(t, staffRow.row.id) };
    const res = await redeem(self, await presenceFor(self, qrOf(member.row.id)), "invite");
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("self_redemption_blocked");

    const held = await makeHeldRedemption(t, member.row.id);
    const consume = await self.client.post("/counter/redemptions/consume", { memberRef: refFor(t, self, member.row.id), redemptionId: held.id });
    expect(consume.status).toBe(403);
    expect(consume.error?.code).toBe("self_redemption_blocked");
    expect((await t.db.selectFrom("redemptions").select("status").where("id", "=", held.id).executeTakeFirstOrThrow()).status).toBe("held");
    // a colleague hands it over
    const colleague = await till(t);
    expect((await colleague.client.post("/counter/redemptions/consume", { memberRef: refFor(t, colleague, member.row.id), redemptionId: held.id })).status).toBe(200);
  });
});

describe(`${MEMBER_DAILY_REDEMPTIONS} delivered redemption a day, app and till together`, () => {
  it("after one at the till: the till and the app are refused until local midnight", async () => {
    standAtNoon(t);
    const member = await redeemer();
    const cashier = await till(t);
    expect((await redeem(cashier, await presenceFor(cashier, qrOf(member.row.id)), "invite")).status).toBe(201);

    const tillAgain = await redeem(cashier, await presenceFor(cashier, qrOf(member.row.id)), "invite");
    expect(tillAgain.status).toBe(429);
    expect(tillAgain.error?.code).toBe("redemption_daily_limit");
    // noon to midnight in Bogotá
    expect(Number(tillAgain.headers["retry-after"])).toBeGreaterThan(11 * 3600);
    expect(Number(tillAgain.headers["retry-after"])).toBeLessThanOrEqual(12 * 3600);

    const app = await (await memberClient(t, member.row.id)).post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(app.status).toBe(429);
    expect(app.error?.code).toBe("redemption_daily_limit");

    // the next day the allowance is new (a fresh session: the first one is older than a shift)
    t.clock.advance(DAY);
    const tomorrow = await again(t, cashier);
    expect((await redeem(tomorrow, makePresenceRef(t, { memberId: member.row.id, staffId: cashier.id }), "invite")).status).toBe(201);
  });

  it("after one held in the app and handed over: the till is refused", async () => {
    standAtNoon(t);
    const member = await redeemer();
    const cashier = await till(t);
    const held = await makeHeldRedemption(t, member.row.id);
    expect((await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, cashier, member.row.id), redemptionId: held.id })).status).toBe(200);
    const res = await redeem(cashier, await presenceFor(cashier, qrOf(member.row.id)), "invite");
    expect(res.status).toBe(429);
    expect(res.error?.code).toBe("redemption_daily_limit");
  });

  it("a voided one still counts, at the till and in the app", async () => {
    standAtNoon(t);
    const member = await redeemer();
    const cashier = await till(t);
    const lead = await makeStaff(t, { role: "store_lead" });
    const given = await makeCounterRedemption(t, member.row.id, { staffId: cashier.id });
    await withMemberLock(t.db, member.row.id, (trx, row) => voidRedemption(trx, row, given, { staffId: lead.row.id, reason: "wrong_member", note: null, now: t.clock.now() }));
    expect((await memberRow(t, member.row.id)).cerezas).toBe(1000);

    const res = await redeem(cashier, await presenceFor(cashier, qrOf(member.row.id)), "invite");
    expect(res.status).toBe(429);
    expect(res.error?.code).toBe("redemption_daily_limit");
    const resolved = await resolve(cashier, { token: qrOf(member.row.id) });
    expect(resolved.body.member.redeemedToday).toBe(1);
    const app = await (await memberClient(t, member.row.id)).post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(app.error?.code).toBe("redemption_daily_limit");
  });

  it("two tills at once on one member: one wins, the other hears the cap; the balance moves once", async () => {
    standAtNoon(t);
    const member = await redeemer({ cerezas: 300 });
    const one = await till(t);
    const two = await till(t);
    const [a, b] = await Promise.all([
      redeem(one, makePresenceRef(t, { memberId: member.row.id, staffId: one.id }), "invite"),
      redeem(two, makePresenceRef(t, { memberId: member.row.id, staffId: two.id }), "invite"),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 429]);
    expect([a, b].find((res) => res.status === 429)?.error?.code).toBe("redemption_daily_limit");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(150);
  });

  it("the app hold and the till at once: exactly one gets through, and the day ends at one delivered", async () => {
    standAtNoon(t);
    for (let round = 0; round < 5; round += 1) {
      const member = await redeemer();
      const cashier = await till(t);
      const phone = await memberClient(t, member.row.id);
      const [hold, tillRes] = await Promise.all([
        phone.post<{ redemption: { id: string } }>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true }),
        redeem(cashier, makePresenceRef(t, { memberId: member.row.id, staffId: cashier.id }), "invite"),
      ]);
      const wins = [hold.status === 201, tillRes.status === 201].filter(Boolean).length;
      expect(wins, `round ${round}`).toBe(1);
      if (hold.status === 201) {
        // the till heard "a hold is waiting"; the cashier hands that one over
        expect(tillRes.error?.code).toBe("redemption_already_active");
        expect((await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, cashier, member.row.id), redemptionId: hold.body.redemption.id })).status).toBe(200);
      } else {
        expect(hold.error?.code).toBe("redemption_daily_limit");
      }
      // either way, one delivered: both paths are closed for the day
      expect((await redeem(cashier, makePresenceRef(t, { memberId: member.row.id, staffId: cashier.id }), "invite")).error?.code).toBe("redemption_daily_limit");
      expect((await phone.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).error?.code).toBe("redemption_daily_limit");
      const delivered = await t.db.selectFrom("redemptions").select("id").where("member_id", "=", member.row.id).where("status", "=", "consumed").execute();
      expect(delivered).toHaveLength(1);
    }
  });
});
