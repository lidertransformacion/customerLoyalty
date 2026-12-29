import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminCompositionResponse, CounterTodayResponse, LedgerEntryView } from "@/src/contract/api";
import { LEAD_VOIDS_PER_DAY, MEMBER_EXPORTS_PER_HOUR, SIGNUP_TAKEN_PER_INVITE_PER_HOUR } from "@/src/data/rules";

import { cedulaHmac } from "../src/lib/cedula";
import { createTestApp, type TestApp } from "./helpers/app";
import {
  makeContact,
  makeCounterRedemption,
  makeInviteCode,
  makeMember,
  makePilotStore,
  makePolicy,
  makeStaff,
  memberClient,
  randomCedula,
  staffClient,
} from "./helpers/factories";
import { DAY, refFor, register, standAtNoon, till, type Till } from "./counter/helpers";
import { signedInAdmin } from "./admin/helpers";
import { e164, fakeOtp, freshPhone, freshProof, signupWithProof } from "./helpers/otp";

/**
 * The access findings of the 30-Nov security review, and the server half of the browser review:
 *   S4  no counter work for a cashier or lead without their own cedula on file
 *   S5  a lead does not mark their own cedula seen nor issue their own reset
 *   N3  an admin does not adjust, restore or void their own account or hand-over from the panel
 *   S3  demographics do not move with the test mark
 *   N1  the export cap holds under concurrency
 *   N5  a sign-up refused for a taken cedula is audited and throttled per invite
 *   browser S1 `voidBlockedReason`, N10 one store name
 */

let t: TestApp;

const otp = fakeOtp();

beforeAll(async () => {
  t = await createTestApp({ otp });
  await makePilotStore(t, "calle-93");
  await makePolicy(t);
});

afterAll(() => t.close());

const qr = (memberId: string) => t.ctx.tokens.issueCounterToken(memberId, t.clock.now()).token;

async function presence(who: Till, memberId: string): Promise<string> {
  const res = await who.client.post<{ presenceRef?: string }>("/counter/members/resolve", { token: qr(memberId), purpose: "redeem" });
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.body.presenceRef ?? "";
}


describe("S4: staff without their own cedula on file", () => {
  it("a cashier or a lead with no cedula gets 403 at every counter door; an admin is not stopped", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    for (const role of ["cashier", "store_lead"] as const) {
      const bare = await till(t, role, { cedula: null as never });
      const today = await bare.client.get("/counter/today");
      expect(today.status, role).toBe(403);
      expect(today.error, role).toMatchObject({ code: "forbidden", details: { reason: "staff_cedula_required" } });
      const reg = await register(t, bare, member.row.id);
      expect(reg.status, role).toBe(403);
    }
    const admin = await makeStaff(t, { role: "admin", cedula: null as never });
    const adminTill = await staffClient(t, admin.row.id, "calle-93");
    expect((await adminTill.get("/counter/today")).status).toBe(200);
  });

  it("creating or editing a cashier or lead needs a cedula; nobody clears or changes their own", async () => {
    const admin = await signedInAdmin(t, { cedula: randomCedula() });
    const created = await admin.client.post("/admin/staff", { username: `cajero${Date.now() % 100000}`, name: "Sin Cedula", role: "cashier", storeIds: ["calle-93"] });
    expect(created.status).toBe(400);
    expect(created.error).toMatchObject({ code: "validation_failed", fields: { cedula: "required" } });

    const lead = await makeStaff(t, { role: "store_lead", cedula: randomCedula() });
    const cleared = await admin.client.patch(`/admin/staff/${lead.row.id}`, { cedula: null });
    expect(cleared.status).toBe(400);
    expect(cleared.error).toMatchObject({ code: "validation_failed", fields: { cedula: "required" } });
    // an old account without one cannot be edited without giving one, but can always be switched off
    const legacy = await makeStaff(t, { role: "cashier", cedula: null as never });
    expect((await admin.client.patch(`/admin/staff/${legacy.row.id}`, { name: "Nombre Nuevo" })).status).toBe(400);
    expect((await admin.client.patch(`/admin/staff/${legacy.row.id}`, { active: false })).status).toBe(200);

    const own = await admin.client.patch(`/admin/staff/${admin.row.id}`, { cedula: null });
    expect(own.status).toBe(403);
    expect(own.error).toMatchObject({ code: "forbidden", details: { reason: "own_cedula" } });
    const changed = await admin.client.patch(`/admin/staff/${admin.row.id}`, { cedula: randomCedula() });
    expect(changed.status).toBe(403);
  });
});

describe("S5: a lead on their own account", () => {
  it("does not mark their own cedula seen", async () => {
    standAtNoon(t);
    const cedula = randomCedula();
    const me = await makeMember(t, { cedula, cerezas: 400, name: "Lider Propio" });
    const lead = await till(t, "store_lead", { cedula });
    const resolved = await lead.client.post<{ memberRef: string }>("/counter/members/resolve", { cedula });
    expect(resolved.status).toBe(200);
    const seen = await lead.client.post("/counter/members/id-seen", { memberRef: resolved.body.memberRef, cedula });
    expect(seen.status).toBe(403);
    expect(seen.error?.code).toBe("self_redemption_blocked");
    expect((await t.db.selectFrom("members").select("verification_level").where("id", "=", me.row.id).executeTakeFirstOrThrow()).verification_level).toBe(0);
    t.clock.reset();
  });
});

describe("N3: an admin on their own member account, from the panel", () => {
  it("does not adjust it, change its status, nor void their own hand-over", async () => {
    standAtNoon(t);
    const cedula = randomCedula();
    const me = await makeMember(t, { cedula, cerezas: 0, name: "Admin Propio", status: "suspended" });
    const admin = await signedInAdmin(t, { cedula });
    const adjust = await admin.client.post(`/admin/members/${me.row.id}/adjustments`, { delta: 1000, reason: "ajuste de prueba" }, { idempotencyKey: true });
    expect(adjust.status).toBe(403);
    expect(adjust.error?.code).toBe("self_redemption_blocked");
    const status = await admin.client.post(`/admin/members/${me.row.id}/status`, { status: "active", reason: "me reactivo" });
    expect(status.status).toBe(403);
    expect(status.error?.code).toBe("self_redemption_blocked");

    // an admin at the till hands a reward to somebody else, then tries to void it from the panel
    const other = await makeMember(t, { verificationLevel: 1, cerezas: 500 });
    const handed = await makeCounterRedemption(t, other.row.id, { staffId: admin.row.id });
    const voided = await admin.client.post(`/admin/redemptions/${handed.id}/void`, { reason: "not_delivered" });
    expect(voided.status).toBe(403);
    expect(voided.error?.code).toBe("self_redemption_blocked");
    // another admin may
    const second = await signedInAdmin(t, { cedula: randomCedula() });
    expect((await second.client.post(`/admin/redemptions/${handed.id}/void`, { reason: "not_delivered" })).status).toBe(200);
    t.clock.reset();
  });
});

describe("S3: demographics do not move with the test mark", () => {
  it("marking one member as a test account changes no demographic cell", async () => {
    const plan = [...Array<string>(12).fill("woman"), ...Array<string>(12).fill("man"), ...Array<string>(6).fill("other")];
    for (const gender of plan) {
      const member = await makeMember(t, { cerezas: 0 });
      const phone = await memberClient(t, member.row.id);
      expect((await phone.put("/me/profile-details", { action: "save", gender, birthYear: 1990, consent: true })).status).toBe(200);
    }
    const victim = await makeMember(t, { cerezas: 0 });
    await (await memberClient(t, victim.row.id)).put("/me/profile-details", { action: "save", gender: "non_binary", birthYear: 2001, consent: true });
    const admin = await signedInAdmin(t);
    const snap = async () => (await admin.client.get<AdminCompositionResponse>("/admin/analytics/members")).body.demographics;
    const before = await snap();
    expect((await admin.client.patch(`/admin/members/${victim.row.id}`, { isTest: true })).status).toBe(200);
    const after = await snap();
    expect(JSON.stringify(after.gender)).toBe(JSON.stringify(before.gender));
    expect(JSON.stringify(after.age)).toBe(JSON.stringify(before.age));
  });
});

describe("N1: the export cap under concurrency", () => {
  it("twenty exports at once: exactly the cap goes through", async () => {
    const admin = await signedInAdmin(t);
    const answers = await Promise.all(Array.from({ length: 20 }, () => admin.client.post("/admin/members/export", { reason: "revision mensual" })));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(MEMBER_EXPORTS_PER_HOUR);
    expect(answers.filter((answer) => answer.status !== 200).every((answer) => answer.status === 429)).toBe(true);
  });
});

describe("N5: a sign-up refused for a taken phone", () => {
  it("is audited without the number and throttled per invite", async () => {
    const code = await makeInviteCode(t, { maxUses: 100 });
    /** A proof for a number nobody had when the code was sent, which another account took before the form arrived. */
    const takenProof = async () => {
      const phone = freshPhone();
      const proof = await freshProof(t, otp, t.client(), phone);
      await makeContact(t, (await makeMember(t, { cerezas: 0 })).row.id, { kind: "phone", value: e164(phone) });
      return { proof, phone };
    };
    const anon = t.client();
    const phones: string[] = [];
    for (let n = 0; n < SIGNUP_TAKEN_PER_INVITE_PER_HOUR; n += 1) {
      const { proof, phone } = await takenProof();
      phones.push(phone);
      const res = await anon.post("/auth/signup", signupWithProof(proof, { name: "Prueba Oraculo", inviteCode: code }));
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("phone_taken");
    }
    const rows = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.signup_refused" as never).execute();
    expect(rows.length).toBeGreaterThanOrEqual(SIGNUP_TAKEN_PER_INVITE_PER_HOUR);
    for (const phone of phones) expect(JSON.stringify(rows)).not.toContain(phone.slice(2));
    // over the allowance, the invite answers 429 to everybody for a while: no more yes-or-no
    const { proof } = await takenProof();
    const blocked = await anon.post("/auth/signup", signupWithProof(proof, { name: "Prueba Oraculo", inviteCode: code }));
    expect(blocked.status).toBe(429);
    expect(blocked.error?.code).toBe("rate_limited");
    const free = await freshProof(t, otp, t.client());
    expect((await anon.post("/auth/signup", signupWithProof(free, { name: "Prueba Oraculo", inviteCode: code }))).status).toBe(429);
  });
});

describe("browser S1: why a redemption cannot be voided", () => {
  it("today says lead_daily_limit, own_handover and role", async () => {
    standAtNoon(t);
    const lead = await till(t, "store_lead");
    const cashier = await till(t, "cashier");
    const ids: string[] = [];
    for (let n = 0; n < LEAD_VOIDS_PER_DAY + 1; n += 1) {
      const member = await makeMember(t, { verificationLevel: 1, cerezas: 500 });
      const res = await cashier.client.post<{ redemption: { id: string } }>("/counter/redemptions", { presenceRef: await presence(cashier, member.row.id), rewardId: "invite" }, { idempotencyKey: true });
      expect(res.status).toBe(201);
      ids.push(res.body.redemption.id);
    }
    for (const id of ids.slice(0, LEAD_VOIDS_PER_DAY)) expect((await lead.client.post(`/counter/redemptions/${id}/void`, { reason: "not_delivered" })).status).toBe(200);
    const own = await makeMember(t, { verificationLevel: 1, cerezas: 500 });
    const mine = await lead.client.post<{ redemption: { id: string }; voidBlockedReason?: string }>("/counter/redemptions", { presenceRef: await presence(lead, own.row.id), rewardId: "invite" }, { idempotencyKey: true });
    expect(mine.status).toBe(201);
    expect(mine.body.voidBlockedReason).toBe("own_handover");

    const today = await lead.client.get<CounterTodayResponse>("/counter/today", { query: { scope: "store" } });
    const entries = new Map((today.body.redemptions ?? []).map((entry) => [entry.id, entry as typeof entry & { voidBlockedReason?: string | null }]));
    expect(entries.get(ids[LEAD_VOIDS_PER_DAY] ?? "")).toMatchObject({ voidable: false, voidBlockedReason: "lead_daily_limit" });
    expect(entries.get(mine.body.redemption.id)).toMatchObject({ voidable: false, voidBlockedReason: "own_handover" });
    expect(entries.get(ids[0] ?? "")).toMatchObject({ voidable: false, voidBlockedReason: "already_voided" });

    const forCashier = await cashier.client.get<CounterTodayResponse>("/counter/today");
    const cashierEntry = (forCashier.body.redemptions ?? []).find((entry) => entry.id === ids[LEAD_VOIDS_PER_DAY]) as { voidBlockedReason?: string } | undefined;
    expect(cashierEntry?.voidBlockedReason).toBe("role");
    t.clock.reset();
  });
});

describe("browser N10: one store name in the ledger", () => {
  it("each ledger line carries the store's display name", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { cerezas: 0 });
    const cashier = await till(t, "cashier");
    expect((await register(t, cashier, member.row.id)).status).toBe(201);
    const phone = await memberClient(t, member.row.id);
    const ledger = await phone.get<{ items: (LedgerEntryView & { storeName?: string | null })[] }>("/me/ledger");
    const purchase = ledger.body.items.find((entry) => entry.kind === "purchase");
    expect(purchase?.storeName).toBe("Calle 93");
    void refFor;
    void cedulaHmac;
    t.clock.reset();
  });
});
