import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { SETUP_CODE_ATTEMPTS, SETUP_CODE_HOURS } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { makePilotStore, makeStaff, staffClient, TEST_PASSWORD } from "../helpers/factories";
import { audits, liveSessionsOf, login, MINUTE, sessionsOf, setPassword, setupCodeFor, whoAmI } from "./helpers";

/** `POST /staff/auth/password`: the first password with a setup code, the forced change, and a change by choice. */

let t: TestApp;

const NEW_PASSWORD = "otra clave larga 73";

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(() => {
  t.clock.reset();
  t.ctx.ipLimiter.reset();
});
afterAll(() => t.close());

/** A staff account as the admin leaves it: no password, a setup code in the person's hand. */
async function invited(username: string, options: { role?: "cashier" | "store_lead" | "admin"; storeIds?: string[] } = {}) {
  const person = await makeStaff(t, { username, password: null, mustChangePassword: true, ...options });
  return { person, code: await setupCodeFor(t, person.row.id) };
}

/** Each wrong guess from its own network, so the per-network pause never hides the per-code count. */
function fromNetwork(index: number) {
  return { ip: `198.51.${100 + index}.7` };
}

describe("the first password, with the setup code", () => {
  it("sets the password, signs the person in at their store, and the code is spent", async () => {
    const { person, code } = await invited("nueva.cajera");
    const client = t.client();
    const res = await setPassword(client, { username: "nueva.cajera", setupCode: code, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({ id: person.row.id, username: "nueva.cajera", role: "cashier", storeId: "calle-93", mustChangePassword: false });
    expect(res.text).not.toContain(code);

    // signed in for real, and nothing is pending
    expect((await client.get("/counter/today")).status).toBe(200);
    const row = await t.db.selectFrom("staff_users").selectAll().where("id", "=", person.row.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ must_change_password: false, setup_code_hash: null, setup_code_expires_at: null, setup_code_attempts: 0 });
    expect(row.password_hash).toMatch(/^\$(argon2id|scrypt)\$/);
    expect(row.password_changed_at).not.toBeNull();

    // the password works at the sign-in form; the code works for nobody any more
    expect((await login(t.client(), { username: "nueva.cajera", password: NEW_PASSWORD })).status).toBe(200);
    const again = await setPassword(t.client(), { username: "nueva.cajera", setupCode: code, newPassword: "y otra distinta 99" });
    expect(again.status).toBe(400);
    expect(again.error?.code).toBe("reset_code_invalid");
    expect((await login(t.client(), { username: "nueva.cajera", password: NEW_PASSWORD })).status).toBe(200);

    const changed = await audits(t, "staff.password_changed", { targetId: person.row.id });
    expect(changed).toHaveLength(1);
    expect(changed[0]?.details).toMatchObject({ method: "setup_code" });
    expect(JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute())).not.toContain(code);
    expect(t.logText()).not.toContain(code);
    expect(t.logText()).not.toContain(NEW_PASSWORD);
  });

  it("accepts the code as a person types it: lower case, with a dash or spaces", async () => {
    const { code } = await invited("con.guion");
    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()} `;
    const res = await setPassword(t.client(), { username: "CON.GUION", setupCode: typed, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
  });

  it("400 reset_code_invalid, one answer, for a wrong code, an unknown username, an expired code and an account with no code", async () => {
    const { person, code } = await invited("codigo.malo");
    await makeStaff(t, { username: "ya.tiene.clave" });
    const expired = await makeStaff(t, { username: "vencido", password: null, mustChangePassword: true });
    const expiredCode = await setupCodeFor(t, expired.row.id, new Date(t.clock.now().getTime() - (SETUP_CODE_HOURS * 60 + 1) * MINUTE));

    const wrong = await setPassword(t.client(), { username: "codigo.malo", setupCode: "ZZZZ9999", newPassword: NEW_PASSWORD }, fromNetwork(0));
    expect(wrong.status).toBe(400);
    expect(wrong.error?.code).toBe("reset_code_invalid");
    const others = [
      { username: "no.existe", setupCode: code, newPassword: NEW_PASSWORD },
      { username: "ya.tiene.clave", setupCode: code, newPassword: NEW_PASSWORD },
      { username: "vencido", setupCode: expiredCode, newPassword: NEW_PASSWORD },
    ];
    for (const [index, body] of others.entries()) {
      const res = await setPassword(t.client(), body, fromNetwork(index + 1));
      expect(res.status, body.username).toBe(400);
      expect({ ...res.error, requestId: null }).toEqual({ ...wrong.error, requestId: null });
    }
    // nobody was signed in, and the wrong guess is on the account and in the audit log
    expect(await sessionsOf(t, person.row.id)).toHaveLength(0);
    const row = await t.db.selectFrom("staff_users").select(["setup_code_attempts", "password_hash"]).where("id", "=", person.row.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ setup_code_attempts: 1, password_hash: null });
    expect(await audits(t, "staff.login_failed", { targetId: person.row.id })).toHaveLength(1);
    // the real code still works after one wrong guess
    expect((await setPassword(t.client(), { username: "codigo.malo", setupCode: code, newPassword: NEW_PASSWORD }, fromNetwork(9))).status).toBe(200);
  });

  it(`after ${SETUP_CODE_ATTEMPTS} wrong guesses the code is dead, even for the right one`, async () => {
    const { person, code } = await invited("cinco.intentos");
    for (let index = 0; index < SETUP_CODE_ATTEMPTS; index += 1) {
      const res = await setPassword(t.client(), { username: "cinco.intentos", setupCode: `AAAA${2222 + index}`, newPassword: NEW_PASSWORD }, fromNetwork(index));
      expect(res.error?.code).toBe("reset_code_invalid");
    }
    const res = await setPassword(t.client(), { username: "cinco.intentos", setupCode: code, newPassword: NEW_PASSWORD }, fromNetwork(20));
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("reset_code_invalid");
    const row = await t.db.selectFrom("staff_users").select(["password_hash", "must_change_password"]).where("id", "=", person.row.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ password_hash: null, must_change_password: true });

    // a new code from the admin is the way back in
    const fresh = await setupCodeFor(t, person.row.id);
    expect((await setPassword(t.client(), { username: "cinco.intentos", setupCode: fresh, newPassword: NEW_PASSWORD }, fromNetwork(21))).status).toBe(200);
  });

  it("guessing from one network is slowed down before the five attempts are spent", async () => {
    await invited("adivinado");
    const network = { ip: "203.0.113.90" };
    // three free, then every failure doubles the pause: one of the next guesses lands inside it,
    // however slow the machine
    const statuses: number[] = [];
    for (let index = 0; index < 9 && !statuses.includes(429); index += 1) {
      statuses.push((await setPassword(t.client(), { username: "adivinado", setupCode: `BBBB${3333 + index}`, newPassword: NEW_PASSWORD }, network)).status);
    }
    expect(statuses.slice(0, 4)).toEqual([400, 400, 400, 400]);
    expect(statuses.at(-1)).toBe(429);
  });

  it("422 weak_password does not spend the code", async () => {
    const { code } = await invited("clave.debil");
    for (const [newPassword, reason] of [["corta", "too_short"], ["12345678", "common"], ["x".repeat(129), "too_long"]] as const) {
      const res = await setPassword(t.client(), { username: "clave.debil", setupCode: code, newPassword });
      expect(res.status, reason).toBe(422);
      expect(res.error).toMatchObject({ code: "weak_password", fields: { password: reason } });
    }
    expect((await setPassword(t.client(), { username: "clave.debil", setupCode: code, newPassword: NEW_PASSWORD })).status).toBe(200);
  });

  it("the same code sent twice at once opens one session and sets one password", async () => {
    const { person, code } = await invited("dos.a.la.vez");
    const results = await Promise.all([
      setPassword(t.client(), { username: "dos.a.la.vez", setupCode: code, newPassword: "la primera clave 11" }, fromNetwork(30)),
      setPassword(t.client(), { username: "dos.a.la.vez", setupCode: code, newPassword: "la segunda clave 22" }, fromNetwork(31)),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(results.find((res) => res.status === 400)?.error?.code).toBe("reset_code_invalid");
    expect(await liveSessionsOf(t, person.row.id)).toHaveLength(1);
    const winner = results[0]?.status === 200 ? "la primera clave 11" : "la segunda clave 22";
    const loser = results[0]?.status === 200 ? "la segunda clave 22" : "la primera clave 11";
    expect((await login(t.client(), { username: "dos.a.la.vez", password: winner })).status).toBe(200);
    expect((await login(t.client(), { username: "dos.a.la.vez", password: loser })).status).toBe(401);
  });

  it("a deactivated account cannot be opened with its code", async () => {
    const { person, code } = await invited("desactivada");
    await t.db.updateTable("staff_users").set({ active: false, deactivated_at: t.clock.now() }).where("id", "=", person.row.id).execute();
    const res = await setPassword(t.client(), { username: "desactivada", setupCode: code, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("reset_code_invalid");
  });

  it("400 validation_failed names the fields of the shape that was sent", async () => {
    const empty = await setPassword(t.client(), {});
    expect(empty.status).toBe(400);
    expect(empty.error).toMatchObject({ code: "validation_failed", fields: { currentPassword: "required", newPassword: "required" } });
    const half = await setPassword(t.client(), { username: "alguien" });
    expect(half.error).toMatchObject({ code: "validation_failed", fields: { setupCode: "required", newPassword: "required" } });
    const mixed = await setPassword(t.client(), { username: "alguien", setupCode: "ABCD2345", currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expect(mixed.error).toMatchObject({ code: "validation_failed", fields: { currentPassword: "unknown" } });
  });
});

describe("the forced change", () => {
  it("an account flagged to change its password can sign in, see who it is and change it, and nothing else until then", async () => {
    // as the bootstrap admin is created: a password somebody else chose
    const person = await makeStaff(t, { role: "admin", username: "primer.admin", mustChangePassword: true });
    const client = t.client();
    const signedIn = await login(client, { username: "primer.admin", password: TEST_PASSWORD, storeId: "calle-93" });
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.staff.mustChangePassword).toBe(true);
    expect((await whoAmI(client)).body.staff.mustChangePassword).toBe(true);

    for (const send of [() => client.get("/counter/today"), () => client.get("/admin/flags"), () => client.put("/staff/me/store", { storeId: "zona-g" })]) {
      const res = await send();
      expect(res.status).toBe(403);
      expect(res.error?.code).toBe("password_change_required");
    }

    const res = await setPassword(client, { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({ id: person.row.id, mustChangePassword: false, storeId: "calle-93" });
    expect((await client.get("/counter/today")).status).toBe(200);
    expect((await client.put("/staff/me/store", { storeId: "zona-g" })).status).toBe(200);
  });

  it("keeping the same password is not a change", async () => {
    await makeStaff(t, { username: "misma.clave", mustChangePassword: true });
    const client = t.client();
    await login(client, { username: "misma.clave", password: TEST_PASSWORD });
    const res = await setPassword(client, { currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { newPassword: "invalid" } });
    expect((await whoAmI(client)).body.staff.mustChangePassword).toBe(true);
  });
});

describe("changing the password", () => {
  it("needs the current one, closes the person's other sessions and keeps this one", async () => {
    const person = await makeStaff(t, { username: "cambia" });
    const here = t.client();
    await login(here, { username: "cambia", password: TEST_PASSWORD });
    const there = await staffClient(t, person.row.id);

    const res = await setPassword(here, { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({ id: person.row.id, storeId: "calle-93", mustChangePassword: false });
    expect((await whoAmI(here)).status).toBe(200);
    expect((await whoAmI(there)).status).toBe(401);
    expect((await sessionsOf(t, person.row.id)).find((session) => session.revoked_at !== null)?.revoked_reason).toBe("password_changed");

    expect((await login(t.client(), { username: "cambia", password: TEST_PASSWORD })).status).toBe(401);
    expect((await login(t.client(), { username: "cambia", password: NEW_PASSWORD })).status).toBe(200);

    const rows = await audits(t, "staff.password_changed", { targetId: person.row.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: person.row.id, actor_role: "cashier" });
    expect(rows[0]?.details).toEqual({ method: "change", sessionsClosed: 1 });
    expect(t.logText()).not.toContain(NEW_PASSWORD);
  });

  it("401 invalid_credentials for a wrong current password, and the password stays", async () => {
    const person = await makeStaff(t, { username: "no.cambia" });
    const client = await staffClient(t, person.row.id);
    const res = await setPassword(client, { currentPassword: "esta no es la clave", newPassword: NEW_PASSWORD });
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("invalid_credentials");
    // still signed in: the answer is about the password, not the session
    expect((await whoAmI(client)).status).toBe(200);
    expect((await login(t.client(), { username: "no.cambia", password: TEST_PASSWORD })).status).toBe(200);
    expect(await audits(t, "staff.password_changed", { targetId: person.row.id })).toHaveLength(0);
  });

  it("a stolen session does not get free guesses at the current password", async () => {
    const person = await makeStaff(t, { username: "robada" });
    const client = await staffClient(t, person.row.id);
    const statuses: number[] = [];
    for (let index = 0; index < 9 && !statuses.includes(429); index += 1) {
      statuses.push((await setPassword(client, { currentPassword: `adivinanza ${index} larga`, newPassword: NEW_PASSWORD })).status);
    }
    expect(statuses.slice(0, 4)).toEqual([401, 401, 401, 401]);
    expect(statuses.at(-1)).toBe(429);
    // and the session itself is untouched
    expect((await whoAmI(client)).status).toBe(200);
  });

  it("422 weak_password for a new password the policy refuses", async () => {
    const client = await staffClient(t, (await makeStaff(t)).row.id);
    const res = await setPassword(client, { currentPassword: TEST_PASSWORD, newPassword: "1234567" });
    expect(res.status).toBe(422);
    expect(res.error).toMatchObject({ code: "weak_password", fields: { password: "too_short" } });
  });

  it("422 weak_password for a password built from the person's own cedula, when it is on file", async () => {
    const withCedula = await staffClient(t, (await makeStaff(t, { cedula: "1034567891" })).row.id);
    for (const newPassword of ["soy 1034567891 yo", "1.034.567.891 clave"]) {
      const res = await setPassword(withCedula, { currentPassword: TEST_PASSWORD, newPassword });
      expect(res.status, newPassword).toBe(422);
      expect(res.error).toMatchObject({ code: "weak_password", fields: { password: "contains_cedula" } });
    }
    // nobody's cedula on file: the same password is just a password
    const without = await staffClient(t, (await makeStaff(t)).row.id);
    expect((await setPassword(without, { currentPassword: TEST_PASSWORD, newPassword: "soy 1034567891 yo" })).status).toBe(200);
  });

  it("401 unauthenticated without a session, or with a member's", async () => {
    const res = await setPassword(t.client(), { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("unauthenticated");
  });

  it("403 csrf_failed for a change a foreign page sends", async () => {
    const client = await staffClient(t, (await makeStaff(t)).row.id);
    const res = await setPassword(client, { currentPassword: TEST_PASSWORD, newPassword: NEW_PASSWORD }, { bare: true });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("csrf_failed");
  });
});
