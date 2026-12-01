import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cedulaHmac } from "../../src/lib/cedula";
import { passwordContainsCedulaOf } from "../../src/lib/password";
import { THROTTLE_FREE_FAILURES } from "../../src/lib/ratelimit";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, memberClient } from "../helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());
afterEach(() => vi.restoreAllMocks());

const NEW_PASSWORD = "una clave nueva y larga 88";

describe("POST /me/password", () => {
  it("changes the password with the current one, keeps this session and closes the others", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const otherPhone = await memberClient(t, member.row.id);
    const thirdPhone = await memberClient(t, member.row.id);
    const bystander = await memberClient(t, (await makeMember(t)).row.id);

    t.clock.advance(60_000);
    const res = await browser.post("/me/password", { currentPassword: member.password, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(204);
    expect(res.text).toBe("");

    expect((await browser.get("/me")).status).toBe(200);
    expect((await otherPhone.get("/me")).status).toBe(401);
    expect((await thirdPhone.get("/me")).status).toBe(401);
    // nobody else's session is touched
    expect((await bystander.get("/me")).status).toBe(200);
    const closed = await t.db.selectFrom("sessions").select("revoked_reason").where("member_id", "=", member.row.id).where("revoked_at", "is not", null).execute();
    expect(closed.map((session) => session.revoked_reason)).toEqual(["password_changed", "password_changed"]);

    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password })).status).toBe(401);
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: NEW_PASSWORD })).status).toBe(200);

    const row = await t.db.selectFrom("members").select(["password_hash", "password_changed_at", "redemptions_frozen_until"]).where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row.password_hash).not.toBe(member.row.password_hash);
    expect(row.password_changed_at.getTime()).toBeGreaterThan(member.row.password_changed_at.getTime() + 30_000);
    // the member's own change freezes nothing: only a reset at the counter does
    expect(row.redemptions_frozen_until).toBeNull();

    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.password_changed").where("target_id", "=", member.row.id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toEqual({ sessionsClosed: 2 });
  });

  it("refuses a wrong current password with 401 invalid_credentials and changes nothing", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const otherPhone = await memberClient(t, member.row.id);
    const res = await browser.post("/me/password", { currentPassword: "no es esta clave", newPassword: NEW_PASSWORD });
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("invalid_credentials");
    // the session is not lost for a typo, and the other phone stays signed in
    expect((await browser.get("/me")).status).toBe(200);
    expect((await otherPhone.get("/me")).status).toBe(200);
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password })).status).toBe(200);
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: NEW_PASSWORD })).status).toBe(401);
  });

  it("refuses a weak new password before the current one is even checked", async () => {
    const member = await makeMember(t, { cedula: "1034567891" });
    const browser = await memberClient(t, member.row.id);
    const verify = vi.spyOn(t.ctx.hasher, "verify");
    const cases: [string, string][] = [
      ["corta", "too_short"],
      ["contraseña", "common"],
      ["x".repeat(129), "too_long"],
      // the server keeps no cedula to compare with, only its keyed hash: the check still holds
      ["soy 1034567891 yo", "contains_cedula"],
      ["soy 1.034.567.891 yo", "contains_cedula"],
      ["a91034567891b", "contains_cedula"],
    ];
    for (const [newPassword, reason] of cases) {
      const res = await browser.post("/me/password", { currentPassword: member.password, newPassword });
      expect(res.status, newPassword.slice(0, 14)).toBe(422);
      expect(res.error).toMatchObject({ code: "weak_password", fields: { password: reason } });
    }
    expect(verify).not.toHaveBeenCalled();
    // somebody else's cedula inside the password is nobody's business
    expect((await browser.post("/me/password", { currentPassword: member.password, newPassword: "soy 1098765432 yo" })).status).toBe(204);
  });

  it("keeping the same password is not a change (the staff rule): 400, and no session is closed", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const other = await memberClient(t, member.row.id);
    const res = await browser.post("/me/password", { currentPassword: member.password, newPassword: member.password });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { newPassword: "invalid" } });
    expect((await other.get("/me")).status).toBe(200);
  });

  it("refuses a malformed form and a stranger", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    expect((await browser.post("/me/password", {})).error).toMatchObject({ code: "validation_failed", fields: { currentPassword: "required", newPassword: "required" } });
    expect((await browser.post("/me/password", { currentPassword: "a", newPassword: NEW_PASSWORD, cedula: "1032456789" })).error?.code).toBe("validation_failed");
    expect((await t.client().post("/me/password", { currentPassword: "a", newPassword: NEW_PASSWORD })).status).toBe(401);
  });

  it("slows guesses at the current password from a stolen session, whatever address they come from", async () => {
    const member = await makeMember(t);
    const thief = await memberClient(t, member.row.id);
    const guess = (currentPassword: string, ip: string) => thief.post("/me/password", { currentPassword, newPassword: NEW_PASSWORD }, { ip });

    for (let attempt = 0; attempt <= THROTTLE_FREE_FAILURES; attempt += 1) {
      expect((await guess("no es esta clave", `192.0.2.${attempt + 1}`)).status).toBe(401);
    }
    const verify = vi.spyOn(t.ctx.hasher, "verify");
    const paused = await guess(member.password, "192.0.2.200");
    expect(paused.status).toBe(429);
    expect(paused.error).toMatchObject({ code: "rate_limited", retryAfter: expect.any(Number) });
    expect(verify).not.toHaveBeenCalled();
    // the owner still signs in at once: the pause is on the password change, not on the account
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password })).status).toBe(200);

    t.clock.advance(1100);
    expect((await guess(member.password, "192.0.2.201")).status).toBe(204);
    // a right answer wipes the slate
    expect((await thief.post("/me/password", { currentPassword: "no es esta clave", newPassword: "otra mas distinta 99" })).status).toBe(401);
  });

  it("two changes at once with the same current password: one wins, and its password is the one that works", async () => {
    const member = await makeMember(t);
    const one = await memberClient(t, member.row.id);
    const two = await memberClient(t, member.row.id);
    const answers = await Promise.all([
      one.post("/me/password", { currentPassword: member.password, newPassword: "la primera clave nueva 1" }),
      two.post("/me/password", { currentPassword: member.password, newPassword: "la segunda clave nueva 2" }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([204, 401]);
    const winner = answers[0]?.status === 204 ? "la primera clave nueva 1" : "la segunda clave nueva 2";
    const loser = winner === "la primera clave nueva 1" ? "la segunda clave nueva 2" : "la primera clave nueva 1";
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: winner })).status).toBe(200);
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: loser })).status).toBe(401);
  });

  it("leaves no password in the logs or the audit log", async () => {
    const member = await makeMember(t, { password: "la clave vieja privada 1" });
    const browser = await memberClient(t, member.row.id);
    await browser.post("/me/password", { currentPassword: "un intento privado 2", newPassword: "la clave nueva privada 3" });
    await browser.post("/me/password", { currentPassword: member.password, newPassword: "la clave nueva privada 3" });
    const logs = t.logText();
    const audit = JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
    for (const secret of ["la clave vieja privada 1", "un intento privado 2", "la clave nueva privada 3"]) {
      expect(logs.includes(secret)).toBe(false);
      expect(audit.includes(secret)).toBe(false);
    }
  });
});

describe("passwordContainsCedulaOf", () => {
  const key = Buffer.from("a key that is long enough for the test");
  const member = cedulaHmac(key, "52345678");

  it("finds the member's cedula inside a password without ever having the digits", () => {
    for (const password of ["52345678", "clave52345678", "52.345.678 es mi clave", "x 52 345 678 x", "52-345-678!", "0052345678", "9952345678111"]) {
      expect(passwordContainsCedulaOf(key, password, member), password).toBe(true);
    }
  });

  it("is not fooled by other numbers, by part of the cedula or by another key", () => {
    for (const password of ["52345679", "5234567", "clave sin numeros", "12345678 y 87654321", "52345x678"]) {
      expect(passwordContainsCedulaOf(key, password, member), password).toBe(false);
    }
    expect(passwordContainsCedulaOf(Buffer.from("another key, also long enough for it"), "52345678", member)).toBe(false);
    // an account with no cedula on file (a staff member whose own was never registered) has nothing to match
    expect(passwordContainsCedulaOf(key, "52345678", null)).toBe(false);
  });
});
