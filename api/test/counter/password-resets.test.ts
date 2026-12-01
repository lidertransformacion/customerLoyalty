import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CounterPasswordResetResponse } from "@/src/contract/api";
import { RESETS_PER_STAFF_PER_DAY, RESET_CODE_MINUTES, RESET_MEMBER_COOLDOWN_HOURS } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { redeemPasswordReset } from "../../src/domain/resets";
import { CODE_ALPHABET } from "../../src/lib/codes";
import { createSession } from "../../src/lib/session";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, makePilotStore, randomCedula, type TestMember } from "../helpers/factories";
import { auditText, audits, HOUR, MINUTE, till, type Till } from "./helpers";

/** `POST /counter/password-resets`: a lead, with the document in hand, issues a single-use code. Never a password. */

let t: TestApp;

const ALL = { originalDocument: true, photoMatches: true, nameMatches: true };

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

function issue(who: Till, cedula: string, checks: Record<string, unknown> = ALL) {
  return who.client.post<CounterPasswordResetResponse>("/counter/password-resets", { cedula, checks });
}

function redeem(member: TestMember, code: string) {
  return withMemberLock(t.db, member.row.id, (trx) => redeemPasswordReset(trx, member.row, code, { passwordPepper: t.env.passwordPepper }, t.clock.now()));
}

async function liveSessions(memberId: string): Promise<number> {
  const rows = await t.db.selectFrom("sessions").select("id").where("member_id", "=", memberId).where("revoked_at", "is", null).execute();
  return rows.length;
}

describe("issuing a reset code", () => {
  it("a lead gets an eight-character code for the member behind the cedula, good for fifteen minutes", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t, { name: "Laura Gómez" });
    const res = await issue(lead, member.cedula);
    expect(res.status).toBe(201);
    expect(res.body.code).toHaveLength(8);
    expect([...res.body.code].every((char) => CODE_ALPHABET.includes(char))).toBe(true);
    expect(res.body.memberFirstName).toBe("Laura");
    expect(Object.keys(res.body).sort()).toEqual(["code", "expiresAt", "memberFirstName"]);
    const life = new Date(res.body.expiresAt).getTime() - t.clock.now().getTime();
    expect(life).toBeGreaterThan((RESET_CODE_MINUTES - 1) * MINUTE);
    expect(life).toBeLessThanOrEqual(RESET_CODE_MINUTES * MINUTE);

    // it is the code the member's side accepts, once
    expect(await redeem(member, res.body.code)).toMatchObject({ ok: true, issuedBy: lead.id });
    expect(await redeem(member, res.body.code)).toEqual({ ok: false });
  });

  it("the code is stored as a keyed hash only, and is in no log line and no audit row", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const res = await issue(lead, member.cedula);
    const row = await t.db.selectFrom("password_resets").selectAll().where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row.code_hash).toHaveLength(32);
    expect(row).toMatchObject({ issued_by: lead.id, store_id: "calle-93", checks: ALL, attempts: 0, used_at: null });
    expect(JSON.stringify(row)).not.toContain(res.body.code);

    const rows = await audits(t, "member.password_reset_issued", { targetId: member.row.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: lead.id, actor_role: "store_lead", store_id: "calle-93" });
    expect(rows[0]?.details).toMatchObject({ resetId: row.id, checks: ALL });
    const audit = await auditText(t);
    for (const secret of [res.body.code, member.cedula]) {
      expect(audit).not.toContain(secret);
      expect(t.logText()).not.toContain(secret);
    }
  });

  it("closes every session of the member at once", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    await createSession(t.db, { kind: "member", memberId: member.row.id }, t.clock.now());
    await createSession(t.db, { kind: "member", memberId: member.row.id }, t.clock.now());
    const bystander = await makeMember(t);
    await createSession(t.db, { kind: "member", memberId: bystander.row.id }, t.clock.now());

    expect((await issue(lead, member.cedula)).status).toBe(201);
    expect(await liveSessions(member.row.id)).toBe(0);
    expect(await liveSessions(bystander.row.id)).toBe(1);
    const closed = await t.db.selectFrom("sessions").select("revoked_reason").where("member_id", "=", member.row.id).execute();
    expect(closed.map((row) => row.revoked_reason)).toEqual(["password_reset_issued", "password_reset_issued"]);
    const [row] = await audits(t, "member.password_reset_issued", { targetId: member.row.id });
    expect(row?.details).toMatchObject({ sessionsClosed: 2 });
  });

  it("a newer code cancels the one before it", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const first = await issue(lead, member.cedula);
    const second = await issue(lead, member.cedula);
    expect(second.status).toBe(201);
    expect(second.body.code).not.toBe(first.body.code);
    expect(await redeem(member, first.body.code)).toEqual({ ok: false });
    expect(await redeem(member, second.body.code)).toMatchObject({ ok: true });
  });

  it("an admin may issue one; a cashier may not, and nobody without a session", async () => {
    const member = await makeMember(t);
    expect((await issue(await till(t, "admin"), member.cedula)).status).toBe(201);
    const refused = await issue(await till(t), member.cedula);
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("forbidden");
    const stranger = await t.client().post("/counter/password-resets", { cedula: member.cedula, checks: ALL });
    expect(stranger.status).toBe(401);
  });
});

describe("what a reset is refused for", () => {
  it("422 checks_incomplete unless all three are ticked, and without the ticks nobody learns whether the number has an account", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    for (const missing of ["originalDocument", "photoMatches", "nameMatches"] as const) {
      const known = await issue(lead, member.cedula, { ...ALL, [missing]: false });
      const unknown = await issue(lead, randomCedula(), { ...ALL, [missing]: false });
      expect(known.status, missing).toBe(422);
      expect(known.error?.code).toBe("checks_incomplete");
      expect({ ...unknown.error, requestId: null }).toEqual({ ...known.error, requestId: null });
    }
    expect(await t.db.selectFrom("password_resets").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("400 validation_failed for a check that is missing or is not a boolean", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const missing = await issue(lead, member.cedula, { originalDocument: true, photoMatches: true });
    expect(missing.status).toBe(400);
    expect(missing.error).toMatchObject({ code: "validation_failed", fields: { "checks.nameMatches": "required" } });
    const text = await issue(lead, member.cedula, { ...ALL, photoMatches: "yes" });
    expect(text.error).toMatchObject({ code: "validation_failed", fields: { "checks.photoMatches": "invalid" } });
    const none = await lead.client.post("/counter/password-resets", { cedula: member.cedula });
    expect(none.error).toMatchObject({ code: "validation_failed", fields: { checks: "required" } });
  });

  it("404 member_not_found for a cedula nobody has, 400 for what cannot be one", async () => {
    const lead = await till(t, "store_lead");
    const res = await issue(lead, randomCedula());
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe("member_not_found");
    const malformed = await issue(lead, "99999999");
    expect(malformed.status).toBe(400);
    expect(malformed.error).toMatchObject({ code: "validation_failed", fields: { cedula: "invalid" } });
  });

  it("403 account_suspended for a suspended account", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t, { status: "suspended" });
    const res = await issue(lead, member.cedula);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
  });

  it(`429 reset_limit after ${RESETS_PER_STAFF_PER_DAY} codes by one staff member in a day; a colleague is not held back`, async () => {
    const lead = await till(t, "store_lead");
    const colleague = await till(t, "store_lead");
    const members = await Promise.all([makeMember(t), makeMember(t), makeMember(t), makeMember(t)]);
    for (let index = 0; index < RESETS_PER_STAFF_PER_DAY; index += 1) {
      expect((await issue(lead, members[index]!.cedula)).status).toBe(201);
    }
    const last = members[RESETS_PER_STAFF_PER_DAY]!;
    await createSession(t.db, { kind: "member", memberId: last.row.id }, t.clock.now());
    const res = await issue(lead, last.cedula);
    expect(res.status).toBe(429);
    expect(res.error?.code).toBe("reset_limit");
    expect(res.error?.retryAfter).toBeGreaterThan(23 * 3600);
    expect(res.headers["retry-after"]).toBe(String(res.error?.retryAfter));
    // refused means refused: no code, and the member stays signed in
    expect(await t.db.selectFrom("password_resets").select("id").where("member_id", "=", last.row.id).execute()).toHaveLength(0);
    expect(await liveSessions(last.row.id)).toBe(1);

    expect((await issue(colleague, last.cedula)).status).toBe(201);
  });

  it("five requests by one lead at once still leave three codes: the daily limit is counted one request at a time", async () => {
    const lead = await till(t, "store_lead");
    const members = await Promise.all([makeMember(t), makeMember(t), makeMember(t), makeMember(t), makeMember(t)]);
    const results = await Promise.all(members.map((member) => issue(lead, member.cedula)));
    expect(results.map((res) => res.status).sort()).toEqual([201, 201, 201, 429, 429]);
    for (const res of results.filter((item) => item.status === 429)) expect(res.error?.code).toBe("reset_limit");
    const rows = await t.db.selectFrom("password_resets").select("id").where("issued_by", "=", lead.id).execute();
    expect(rows).toHaveLength(RESETS_PER_STAFF_PER_DAY);
  });

  it(`429 reset_limit for a member whose reset was used in the last ${RESET_MEMBER_COOLDOWN_HOURS} hours, whoever asks`, async () => {
    const lead = await till(t, "store_lead");
    const admin = await till(t, "admin");
    const member = await makeMember(t);
    const first = await issue(lead, member.cedula);
    expect(await redeem(member, first.body.code)).toMatchObject({ ok: true });

    const res = await issue(admin, member.cedula);
    expect(res.status).toBe(429);
    expect(res.error?.code).toBe("reset_limit");
    expect(res.error?.retryAfter).toBeGreaterThan((RESET_MEMBER_COOLDOWN_HOURS - 1) * 3600);

    t.clock.advance(RESET_MEMBER_COOLDOWN_HOURS * HOUR + MINUTE);
    const later = await till(t, "admin");
    expect((await issue(later, member.cedula)).status).toBe(201);
  });

  it("two leads issuing for the same member at once: one code is left standing", async () => {
    const one = await till(t, "store_lead");
    const two = await till(t, "store_lead");
    const member = await makeMember(t);
    const results = await Promise.all([issue(one, member.cedula), issue(two, member.cedula)]);
    expect(results.map((res) => res.status)).toEqual([201, 201]);
    const open = await t.db.selectFrom("password_resets").select("id").where("member_id", "=", member.row.id).where("cancelled_at", "is", null).where("used_at", "is", null).execute();
    expect(open).toHaveLength(1);
    const worked = [];
    for (const res of results) worked.push((await redeem(member, res.body.code)).ok);
    expect(worked.filter(Boolean)).toHaveLength(1);
  });
});
