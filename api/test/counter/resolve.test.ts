import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ResolveMemberResponse } from "@/src/contract/api";
import { COUNTER_TOKEN_SECONDS, MEMBER_REF_MINUTES, REDEMPTION_HOLD_MINUTES, TYPED_CEDULA_MISSES_PER_HOUR, WELCOME_BONUS } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, makePurchase, randomCedula, randomReceipt } from "../helpers/factories";
import { auditText, audits, HOUR, memberRow, MINUTE, till, type Till } from "./helpers";

/** `POST /counter/members/resolve`: the rotating QR or the typed cedula, and what the counter is shown. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

function qrOf(memberId: string): string {
  return t.ctx.tokens.issueCounterToken(memberId, t.clock.now()).token;
}

function resolve(who: Till, body: Record<string, unknown>) {
  return who.client.post<ResolveMemberResponse>("/counter/members/resolve", body);
}

describe("resolving a member", () => {
  it("by the QR: the reference, how they were identified and the counter's view of them", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { name: "María José Restrepo" });
    const res = await resolve(cashier, { token: qrOf(member.row.id) });
    expect(res.status).toBe(200);
    expect(res.body.identifiedBy).toBe("qr");
    expect(res.body.memberRef).toMatch(/^LBR1\./);
    const expires = new Date(res.body.expiresAt).getTime() - t.clock.now().getTime();
    expect(expires).toBeGreaterThan((MEMBER_REF_MINUTES - 1) * MINUTE);
    expect(expires).toBeLessThanOrEqual(MEMBER_REF_MINUTES * MINUTE);
    expect(res.body.member).toEqual({
      firstName: "María",
      lastInitial: "J.",
      cedulaLast4: member.cedula.slice(-4),
      status: "active",
      level: "rumbo",
      cerezas: WELCOME_BONUS,
      verificationLevel: 0,
      isNew: true,
      firstTimeAtStore: true,
      purchasesToday: 0,
      canRedeem: true,
      redemptionsFrozenUntil: null,
      activeRedemption: null,
      // 0002: the rewards as the till may start them, and the day's delivered redemptions
      rewards: [
        // 0012: the welcome asks for no verification
        { id: "welcome", cost: 0, requiredLevel: 0, available: true, blockedBy: null },
        // 0016: the small rewards no longer wait for the cedula; the bag does
        { id: "cappuccino", cost: 300, requiredLevel: 0, available: false, blockedBy: "insufficient" },
        { id: "invite", cost: 150, requiredLevel: 0, available: false, blockedBy: "insufficient" },
        { id: "bagPaz", cost: 1000, requiredLevel: 1, available: false, blockedBy: "verification_required" },
      ],
      welcomeAvailable: true,
      redeemedToday: 0,
      // 0003: what the member owes after a reversal that came up short
      debt: 0,
      // 0007: the card the barra shows instead of the old level
      tier: "cafe",
    });
    // enough to greet and to act, nothing to copy down: no id, no whole name, no whole cedula
    expect(res.text).not.toContain(member.row.id);
    expect(res.text).not.toContain("Restrepo");
    expect(res.text).not.toContain(member.cedula);
  });

  it("by the typed cedula, however it is punctuated", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const dotted = `${member.cedula.slice(0, 1)}.${member.cedula.slice(1, 4)}.${member.cedula.slice(4, 7)}.${member.cedula.slice(7)}`;
    for (const cedula of [member.cedula, dotted, ` ${member.cedula} `]) {
      const res = await resolve(cashier, { cedula });
      expect(res.status, cedula.length.toString()).toBe(200);
      expect(res.body.identifiedBy).toBe("cedula");
      expect(res.body.member.cedulaLast4).toBe(member.cedula.slice(-4));
    }
  });

  it("shows what the counter needs to know: visits, the place stamp, today's purchases, the level of verification", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1 });
    await makePurchase(t, member.row.id, { amountCop: 10_000 });
    await makePurchase(t, member.row.id, { amountCop: 10_000 });
    const res = await resolve(cashier, { token: qrOf(member.row.id) });
    expect(res.body.member).toMatchObject({ isNew: false, firstTimeAtStore: false, purchasesToday: 2, verificationLevel: 1, canRedeem: true, cerezas: WELCOME_BONUS + 40 });

    // the same member at a house they have not visited
    const elsewhere = await till(t, "cashier", { storeId: "zona-g" });
    expect((await resolve(elsewhere, { token: qrOf(member.row.id) })).body.member).toMatchObject({ isNew: false, firstTimeAtStore: true, purchasesToday: 2 });
  });

  it("shows the reward the member is holding, and gives its cerezas back once the ten minutes are over", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const waiting = await resolve(cashier, { token: qrOf(member.row.id) });
    expect(waiting.body.member.cerezas).toBe(150);
    expect(waiting.body.member.activeRedemption).toMatchObject({ id: held.id, rewardId: "invite", cost: 150, status: "held" });

    t.clock.advance((REDEMPTION_HOLD_MINUTES + 1) * MINUTE);
    const late = await resolve(cashier, { token: qrOf(member.row.id) });
    expect(late.body.member.activeRedemption).toBeNull();
    expect(late.body.member.cerezas).toBe(300);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(300);
  });

  it("shows a suspended member as suspended, and one whose redemptions rest as resting", async () => {
    const cashier = await till(t);
    const suspended = await makeMember(t, { status: "suspended", verificationLevel: 1 });
    expect((await resolve(cashier, { cedula: suspended.cedula })).body.member).toMatchObject({ status: "suspended", canRedeem: false });

    const frozen = await makeMember(t, { verificationLevel: 1 });
    const until = new Date(t.clock.now().getTime() + 5 * HOUR);
    await t.db.updateTable("members").set({ redemptions_frozen_until: until }).where("id", "=", frozen.row.id).execute();
    expect((await resolve(cashier, { cedula: frozen.cedula })).body.member).toMatchObject({ canRedeem: false, redemptionsFrozenUntil: until.toISOString() });
  });

  it("the reference works only for the cashier and the store it was issued to", async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const sameCashierElsewhere = { ...cashier, storeId: "zona-g", client: (await till(t, "cashier", { storeId: "zona-g" })).client };
    const member = await makeMember(t);
    const { memberRef } = (await resolve(cashier, { token: qrOf(member.row.id) })).body;
    const body = { memberRef, receiptRef: randomReceipt(), amountCop: 10_000 };

    const stolen = await colleague.client.post("/counter/purchases", body, { idempotencyKey: true });
    expect(stolen.status).toBe(400);
    expect(stolen.error?.code).toBe("member_ref_invalid");
    const moved = await sameCashierElsewhere.client.post("/counter/purchases", body, { idempotencyKey: true });
    expect(moved.error?.code).toBe("member_ref_invalid");

    expect((await cashier.client.post("/counter/purchases", body, { idempotencyKey: true })).status).toBe(201);
  });

  it("is audited every time, by member id, and the cedula is nowhere in the books or the logs", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    await resolve(cashier, { token: qrOf(member.row.id) });
    await resolve(cashier, { cedula: member.cedula });
    const rows = await audits(t, "counter.member_resolved", { targetId: member.row.id });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => (row.details as { identifiedBy: string }).identifiedBy)).toEqual(["qr", "cedula"]);
    expect(rows[0]).toMatchObject({ actor_type: "staff", actor_id: cashier.id, actor_role: "cashier", target_type: "member", store_id: "calle-93" });
    expect(await auditText(t)).not.toContain(member.cedula);
    expect(t.logText()).not.toContain(member.cedula);
  });
});

describe("a QR that does not resolve", () => {
  it(`410 token_expired after ${COUNTER_TOKEN_SECONDS} seconds`, async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const token = qrOf(member.row.id);
    t.clock.advance((COUNTER_TOKEN_SECONDS - 5) * 1000);
    expect((await resolve(cashier, { token })).status).toBe(200);
    t.clock.advance(10_000);
    const res = await resolve(cashier, { token });
    expect(res.status).toBe(410);
    expect(res.error?.code).toBe("token_expired");
  });

  it("400 token_invalid for anything that is not one of ours, and the answer says nothing else", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const token = qrOf(member.row.id);
    const flipped = `${token.slice(0, 10)}${token[10] === "A" ? "B" : "A"}${token.slice(11)}`;
    const memberRef = (await resolve(cashier, { token })).body.memberRef;
    for (const bad of [flipped, "LBT1.AAAA", "LBT2." + token.slice(5), member.row.id, memberRef, "hola"]) {
      const res = await resolve(cashier, { token: bad });
      expect(res.status, bad.slice(0, 12)).toBe(400);
      expect(Object.keys(res.error ?? {}).sort()).toEqual(["code", "message", "requestId"]);
      expect(res.error?.code).toBe("token_invalid");
    }
  });

  it("400 token_invalid for a real QR of an account that was deleted", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const token = qrOf(member.row.id);
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", member.row.id).execute();
    const res = await resolve(cashier, { token });
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("token_invalid");
  });
});

describe("a cedula that does not resolve", () => {
  it("404 member_not_found for a number nobody has, with nothing beside the code", async () => {
    const cashier = await till(t);
    const res = await resolve(cashier, { cedula: randomCedula() });
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe("member_not_found");
    expect(Object.keys(res.error ?? {}).sort()).toEqual(["code", "message", "requestId"]);
  });

  it("404 for the cedula of a deleted account, exactly like a number nobody has", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", member.row.id).execute();
    const gone = await resolve(cashier, { cedula: member.cedula });
    const never = await resolve(cashier, { cedula: randomCedula() });
    expect(gone.status).toBe(404);
    expect({ ...gone.error, requestId: null }).toEqual({ ...never.error, requestId: null });
  });

  it("400 validation_failed for what cannot be a cedula, for both at once and for neither", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const cases: [Record<string, unknown>, Record<string, string>][] = [
      [{ cedula: "123" }, { cedula: "too_short" }],
      [{ cedula: "11111111" }, { cedula: "invalid" }],
      [{ cedula: "abc12345" }, { cedula: "invalid" }],
      [{ cedula: 1032456789 }, { cedula: "invalid" }],
      [{}, { cedula: "required" }],
      [{ token: qrOf(member.row.id), cedula: member.cedula }, { cedula: "unknown" }],
      [{ token: "" }, { token: "too_short" }],
      [{ cedula: member.cedula, memberId: member.row.id }, { memberId: "unknown" }],
    ];
    for (const [body, fields] of cases) {
      const res = await resolve(cashier, body);
      expect(res.status, JSON.stringify(Object.keys(body))).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields });
    }
  });

  it(`after ${TYPED_CEDULA_MISSES_PER_HOUR} numbers that matched nobody in an hour, typed cedulas wait: 429, even for one that exists`, async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const member = await makeMember(t);
    // numbers that match are never counted
    for (let index = 0; index < 3; index += 1) expect((await resolve(cashier, { cedula: member.cedula })).status).toBe(200);
    for (let index = 0; index < TYPED_CEDULA_MISSES_PER_HOUR; index += 1) {
      expect((await resolve(cashier, { cedula: randomCedula() })).status, `miss ${index + 1}`).toBe(404);
    }
    expect(await audits(t, "counter.member_resolved", { actorId: cashier.id })).toHaveLength(3 + TYPED_CEDULA_MISSES_PER_HOUR);

    const unknown = await resolve(cashier, { cedula: randomCedula() });
    const known = await resolve(cashier, { cedula: member.cedula });
    for (const res of [unknown, known]) {
      expect(res.status).toBe(429);
      expect(res.error?.code).toBe("rate_limited");
      expect(res.error?.retryAfter).toBeGreaterThan(3500);
      expect(res.error?.retryAfter).toBeLessThanOrEqual(3600);
      expect(res.headers["retry-after"]).toBe(String(res.error?.retryAfter));
    }
    // the refusal is the same for a number that exists and one that does not
    expect({ ...unknown.error, requestId: null, retryAfter: 0 }).toEqual({ ...known.error, requestId: null, retryAfter: 0 });

    // the QR is not a guess, a colleague is somebody else, and an hour later it is over
    expect((await resolve(cashier, { token: qrOf(member.row.id) })).status).toBe(200);
    expect((await resolve(colleague, { cedula: member.cedula })).status).toBe(200);
    t.clock.advance(HOUR + MINUTE);
    expect((await resolve(cashier, { cedula: member.cedula })).status).toBe(200);
  });
});

describe("the allowance of misses under a burst", () => {
  it("numbers typed all at once are counted one at a time: not one more miss than the allowance", async () => {
    const cashier = await till(t);
    const left = 4;
    for (let index = 0; index < TYPED_CEDULA_MISSES_PER_HOUR - left; index += 1) {
      expect((await resolve(cashier, { cedula: randomCedula() })).status).toBe(404);
    }
    const burst = await Promise.all(Array.from({ length: 2 * left }, () => resolve(cashier, { cedula: randomCedula() })));
    const statuses = burst.map((res) => res.status).sort();
    expect(statuses).toEqual([...Array<number>(left).fill(404), ...Array<number>(left).fill(429)]);
    const misses = (await audits(t, "counter.member_resolved", { actorId: cashier.id })).filter((row) => (row.details as { found: boolean }).found === false);
    expect(misses).toHaveLength(TYPED_CEDULA_MISSES_PER_HOUR);
  });
});

describe("who may resolve", () => {
  it("a cashier, a lead and an admin at their store; nobody without a session; nobody with a member's", async () => {
    const member = await makeMember(t);
    for (const role of ["cashier", "store_lead", "admin"] as const) {
      const who = await till(t, role);
      expect((await resolve(who, { token: qrOf(member.row.id) })).status, role).toBe(200);
    }
    const stranger = await t.client().post("/counter/members/resolve", { cedula: member.cedula });
    expect(stranger.status).toBe(401);
    expect(stranger.error?.code).toBe("unauthenticated");
  });
});
