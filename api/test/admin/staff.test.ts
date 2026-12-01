import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminStaffResponse, AdminStaffRow, StaffSetupCodeResponse } from "@/src/contract/api";

import { withTransaction } from "../../src/db/tx";
import { redeemSetupCodeResult } from "../../src/domain/staff";
import { cedulaHmac } from "../../src/lib/cedula";
import { CODE_ALPHABET, setupCodeHash } from "../../src/lib/codes";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { expectPastTheDoor } from "../helpers/expect";
import { makePilotStore, makeStaff, randomCedula, staffClient } from "../helpers/factories";
import { auditRows, auditText, signedInAdmin } from "./helpers";

let t: TestApp;
let admin: TestClient;
let adminId: string;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  const signedIn = await signedInAdmin(t, { name: "Admin Del Equipo" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
});

afterAll(() => t.close());

const HOUR = 3_600_000;
const create = (body: unknown, client: TestClient = admin) => client.post<StaffSetupCodeResponse>("/admin/staff", body);
const update = (id: string, body: unknown, client: TestClient = admin) => client.patch<AdminStaffResponse>(`/admin/staff/${id}`, body);
const issueCode = (id: string, client: TestClient = admin) => client.post<StaffSetupCodeResponse>(`/admin/staff/${id}/setup-code`);
const staffRow = (app: TestApp, id: string) => app.db.selectFrom("staff_users").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
const storesOf = async (app: TestApp, id: string) => (await app.db.selectFrom("staff_stores").select("store_id").where("staff_id", "=", id).orderBy("store_id").execute()).map((row) => row.store_id);

describe("creating staff", () => {
  it("creates a cashier with no password and hands over a setup code once", async () => {
    const cedula = randomCedula();
    const res = await create({ username: "  Cajera.Nueva ", name: "  Paula   Díaz ", role: "cashier", storeIds: ["zona-g", "calle-93", "zona-g"], cedula });
    expect(res.status).toBe(201);
    expect(res.body.staff).toMatchObject({
      username: "cajera.nueva",
      name: "Paula Díaz",
      role: "cashier",
      storeIds: ["calle-93", "zona-g"],
      active: true,
      mustChangePassword: true,
      // no password yet, but a setup code that works
      hasPassword: true,
      lastLoginAt: null,
    });
    const code = res.body.setupCode;
    expect(code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{8}$`));
    const expires = new Date(res.body.setupCodeExpiresAt).getTime() - t.clock.now().getTime();
    expect(expires).toBeGreaterThan(47 * HOUR);
    expect(expires).toBeLessThanOrEqual(48 * HOUR);

    // only the keyed hash of the code and of the cedula is stored
    const row = await staffRow(t, res.body.staff.id);
    expect(row).toMatchObject({ password_hash: null, must_change_password: true, created_by: adminId, setup_code_attempts: 0 });
    expect(row.setup_code_hash?.equals(setupCodeHash({ passwordPepper: t.env.passwordPepper }, code))).toBe(true);
    expect(row.cedula_hmac?.equals(cedulaHmac(t.env.cedulaHmacKey, cedula))).toBe(true);
    expect(await storesOf(t, row.id)).toEqual(["calle-93", "zona-g"]);

    // and it is the code the staff module will accept
    const redeemed = await withTransaction(t.db, async (trx) => [
      await redeemSetupCodeResult(trx, row, "ZZZZZZZZ", { passwordPepper: t.env.passwordPepper }, t.clock.now()),
      await redeemSetupCodeResult(trx, row, code.toLowerCase(), { passwordPepper: t.env.passwordPepper }, t.clock.now()),
    ]);
    expect(redeemed).toEqual([false, true]);

    const created = (await auditRows(t, "staff.created")).filter((entry) => entry.target_id === row.id);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actor_id: adminId, actor_role: "admin", target_type: "staff", details: { role: "cashier", storeIds: ["zona-g", "calle-93"], selfCheck: true } });
    expect((await auditRows(t, "staff.setup_code_issued")).filter((entry) => entry.target_id === row.id)).toHaveLength(1);
    const log = await auditText(t);
    for (const secret of [code, cedula]) {
      expect(log).not.toContain(secret);
      expect(t.logText()).not.toContain(secret);
    }
  });

  it("creates a lead and another admin; an admin works at no store in particular", async () => {
    // a lead or a cashier needs their own cedula (0003, review S4); an admin may come without
    const without = await create({ username: "encargada1", name: "Marta Ruiz", role: "store_lead", storeIds: ["calle-93"] });
    expect(without.status).toBe(400);
    expect(without.error).toMatchObject({ code: "validation_failed", fields: { cedula: "required" } });
    const lead = await create({ username: "encargada1", name: "Marta Ruiz", role: "store_lead", storeIds: ["calle-93"], cedula: randomCedula() });
    expect(lead.status).toBe(201);
    expect(lead.body.staff).toMatchObject({ role: "store_lead", storeIds: ["calle-93"], hasCedula: true });

    const second = await create({ username: "admin2", name: "Segunda Admin", role: "admin", storeIds: [] });
    expect(second.status).toBe(201);
    expect(second.body.staff).toMatchObject({ role: "admin", storeIds: [], hasPassword: true });
    expect(second.body.setupCode).not.toBe(lead.body.setupCode);
  });

  it("refuses a taken username, a bad one, a role that is not enforced, and stores that do not fit the role", async () => {
    const before = (await t.db.selectFrom("staff_users").select("id").execute()).length;
    const base = { username: "repetido", name: "Persona Repetida", role: "cashier", storeIds: ["calle-93"], cedula: randomCedula() };
    expect((await create(base)).status).toBe(201);
    for (const username of ["repetido", "REPETIDO", " Repetido "]) {
      const res = await create({ ...base, username });
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("username_taken");
    }
    const bad: [Record<string, unknown>, string, string][] = [
      [{ ...base, username: "ab" }, "username", "invalid"],
      [{ ...base, username: "con espacio" }, "username", "invalid"],
      [{ ...base, username: "-guion" }, "username", "invalid"],
      [{ ...base, username: "otro1", role: "marketing" }, "role", "invalid"],
      [{ ...base, username: "otro2", storeIds: [] }, "storeIds", "required"],
      [{ ...base, username: "otro3", role: "admin" }, "storeIds", "invalid"],
      [{ ...base, username: "otro4", storeIds: ["calle-93", "no-existe"] }, "storeIds", "unknown"],
      [{ ...base, username: "otro5", cedula: "no es una cédula" }, "cedula", "invalid"],
      [{ ...base, username: "otro6", name: "X" }, "name", "too_short"],
      [{ ...base, username: "otro7", password: "una clave que nadie pidió" }, "password", "unknown"],
    ];
    for (const [body, field, word] of bad) {
      const res = await create(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error, JSON.stringify(body)).toMatchObject({ code: "validation_failed", fields: { [field]: word } });
    }
    expect((await create({ username: "otro8", role: "cashier", storeIds: ["calle-93"] })).error?.fields).toHaveProperty("name");
    expect((await t.db.selectFrom("staff_users").select("id").execute()).length).toBe(before + 1);
  });

  it("lists the team with their stores, the active ones first", async () => {
    const off = await makeStaff(t, { role: "cashier", name: "Aaa Inactiva", active: false, storeIds: ["usaquen"] });
    const res = await admin.get<{ items: AdminStaffRow[] }>("/admin/staff");
    expect(res.status).toBe(200);
    const total = (await t.db.selectFrom("staff_users").select("id").execute()).length;
    expect(res.body.items).toHaveLength(total);
    const active = res.body.items.map((item) => item.active);
    expect(active).toEqual([...active].sort((a, b) => Number(b) - Number(a)));
    expect(res.body.items.at(-1)).toMatchObject({ id: off.row.id, active: false, storeIds: ["usaquen"], hasPassword: true });
    expect(res.body.items.find((item) => item.id === adminId)).toMatchObject({ role: "admin", storeIds: [], hasPassword: true, mustChangePassword: false });
    // the list shows no member, so reading it leaves no line
    // `hasCedula` says whether one is on file (0002); the number, its hash and its digits never leave
    expect(res.text.replace(/"hasCedula":(true|false)/g, "")).not.toMatch(/password_hash|setup_code|cedula/i);
  });
});

describe("editing staff", () => {
  it("changes the name, the stores and the role, and logs what changed", async () => {
    const person = await makeStaff(t, { role: "cashier", name: "Nombre Viejo", storeIds: ["calle-93"] });
    const res = await update(person.row.id, { name: "Nombre Nuevo", storeIds: ["zona-g", "usaquen"], role: "store_lead" });
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({ id: person.row.id, name: "Nombre Nuevo", role: "store_lead", storeIds: ["usaquen", "zona-g"], active: true });
    expect(await storesOf(t, person.row.id)).toEqual(["usaquen", "zona-g"]);
    const audited = (await auditRows(t, "staff.updated")).filter((entry) => entry.target_id === person.row.id);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor_id: adminId, details: { changed: ["name", "role", "storeIds"], role: "store_lead", active: true, sessionsRevoked: 0 } });

    // the same values again: nothing to change, nothing to log
    expect((await update(person.row.id, { name: "Nombre Nuevo", role: "store_lead" })).status).toBe(200);
    expect((await auditRows(t, "staff.updated")).filter((entry) => entry.target_id === person.row.id)).toHaveLength(1);
  });

  it("an admin has no store list; leaving the role needs one", async () => {
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93", "zona-g"] });
    expect((await update(person.row.id, { role: "admin", storeIds: ["calle-93"] })).error).toMatchObject({ code: "validation_failed", fields: { storeIds: "invalid" } });
    const promoted = await update(person.row.id, { role: "admin" });
    expect(promoted.body.staff).toMatchObject({ role: "admin", storeIds: [] });
    expect(await storesOf(t, person.row.id)).toEqual([]);

    expect((await update(person.row.id, { role: "cashier" })).error).toMatchObject({ code: "validation_failed", fields: { storeIds: "required" } });
    expect((await update(person.row.id, { role: "cashier", storeIds: ["no-existe"] })).error).toMatchObject({ code: "validation_failed", fields: { storeIds: "unknown" } });
    const demoted = await update(person.row.id, { role: "cashier", storeIds: ["usaquen"] });
    expect(demoted.body.staff).toMatchObject({ role: "cashier", storeIds: ["usaquen"] });
    expect((await update(person.row.id, { storeIds: [] })).error).toMatchObject({ code: "validation_failed", fields: { storeIds: "required" } });
  });

  it("stores the person's own cedula as a hash only; an active cashier keeps one, a switched-off one may lose it", async () => {
    const cedula = randomCedula();
    const person = await makeStaff(t, { role: "cashier" });
    expect((await update(person.row.id, { cedula })).status).toBe(200);
    expect((await staffRow(t, person.row.id)).cedula_hmac?.equals(cedulaHmac(t.env.cedulaHmacKey, cedula))).toBe(true);
    expect((await update(person.row.id, { cedula: "123" })).status).toBe(400);
    // 0003 (review S4): an active cashier or lead without one could credit themselves unseen
    expect((await update(person.row.id, { cedula: null })).error).toMatchObject({ code: "validation_failed", fields: { cedula: "required" } });
    expect((await update(person.row.id, { cedula: null, active: false })).status).toBe(200);
    expect((await staffRow(t, person.row.id)).cedula_hmac).toBeNull();
    expect(await auditText(t)).not.toContain(cedula);
    expect(t.logText()).not.toContain(cedula);
  });

  it("deactivating closes every session of that person at once; reactivating does not reopen them", async () => {
    const person = await makeStaff(t, { role: "cashier", storeIds: ["calle-93"] });
    const till = await staffClient(t, person.row.id, "calle-93");
    const phone = await staffClient(t, person.row.id, "calle-93");
    expectPastTheDoor(await till.get("/counter/today"));

    const res = await update(person.row.id, { active: false });
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({ active: false });
    const sessions = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("staff_id", "=", person.row.id).execute();
    expect(sessions).toHaveLength(2);
    expect(sessions.every((session) => session.revoked_at !== null && session.revoked_reason === "staff_deactivated")).toBe(true);
    for (const client of [till, phone]) expect((await client.get("/counter/today")).status).toBe(401);
    expect((await staffRow(t, person.row.id)).deactivated_at).not.toBeNull();
    expect((await auditRows(t, "staff.updated")).filter((entry) => entry.target_id === person.row.id).at(-1)).toMatchObject({ details: { changed: ["active"], active: false, sessionsRevoked: 2 } });

    const back = await update(person.row.id, { active: true });
    expect(back.body.staff).toMatchObject({ active: true, hasPassword: true });
    expect((await staffRow(t, person.row.id)).deactivated_at).toBeNull();
    expect((await till.get("/counter/today")).status).toBe(401);
    expectPastTheDoor(await (await staffClient(t, person.row.id, "calle-93")).get("/counter/today"));
  });

  it("deactivating kills a setup code that was never used", async () => {
    const created = await create({ username: "nunca.entro", name: "Nunca Entró", role: "cashier", storeIds: ["calle-93"], cedula: randomCedula() });
    expect((await update(created.body.staff.id, { active: false })).body.staff).toMatchObject({ active: false, hasPassword: false });
    const row = await staffRow(t, created.body.staff.id);
    expect(row).toMatchObject({ setup_code_hash: null, setup_code_expires_at: null });
  });

  it("refuses an empty change, an unknown field and a person who does not exist", async () => {
    const person = await makeStaff(t, { role: "cashier" });
    expect((await update(person.row.id, {})).error).toMatchObject({ code: "validation_failed", fields: { body: "required" } });
    expect((await update(person.row.id, { username: "otro" })).error).toMatchObject({ code: "validation_failed", fields: { username: "unknown" } });
    expect((await update(person.row.id, { role: "analyst" })).error).toMatchObject({ code: "validation_failed", fields: { role: "invalid" } });
    const missing = await update(crypto.randomUUID(), { name: "Nadie Aquí" });
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
  });
});

describe("a new setup code", () => {
  it("erases the password, closes the person's sessions and replaces any earlier code", async () => {
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93"] });
    const session = await staffClient(t, person.row.id, "calle-93");
    expectPastTheDoor(await session.get("/counter/today"));

    const first = await issueCode(person.row.id);
    expect(first.status).toBe(201);
    expect(first.body.setupCode).toMatch(new RegExp(`^[${CODE_ALPHABET}]{8}$`));
    expect(first.body.staff).toMatchObject({ id: person.row.id, mustChangePassword: true, hasPassword: true });
    const row = await staffRow(t, person.row.id);
    expect(row.password_hash).toBeNull();
    expect((await session.get("/counter/today")).status).toBe(401);
    expect((await t.db.selectFrom("sessions").select("revoked_reason").where("staff_id", "=", person.row.id).executeTakeFirstOrThrow()).revoked_reason).toBe("setup_code_issued");

    const second = await issueCode(person.row.id);
    expect(second.body.setupCode).not.toBe(first.body.setupCode);
    const fresh = await staffRow(t, person.row.id);
    const keys = { passwordPepper: t.env.passwordPepper };
    expect(fresh.setup_code_hash?.equals(setupCodeHash(keys, second.body.setupCode))).toBe(true);
    expect(fresh.setup_code_hash?.equals(setupCodeHash(keys, first.body.setupCode))).toBe(false);

    const audited = (await auditRows(t, "staff.setup_code_issued")).filter((entry) => entry.target_id === person.row.id);
    expect(audited).toHaveLength(2);
    expect(audited[0]).toMatchObject({ actor_id: adminId, details: { sessionsRevoked: 1 } });
    const log = await auditText(t);
    for (const code of [first.body.setupCode, second.body.setupCode]) {
      expect(log).not.toContain(code);
      expect(t.logText()).not.toContain(code);
    }
  });

  it("a code past its 48 hours no longer counts as a way in", async () => {
    const created = await create({ username: "tarda.mucho", name: "Tarda Mucho", role: "cashier", storeIds: ["calle-93"], cedula: randomCedula() });
    const find = async () => (await admin.get<{ items: AdminStaffRow[] }>("/admin/staff")).body.items.find((item) => item.id === created.body.staff.id);
    expect((await find())?.hasPassword).toBe(true);
    // the admin's own session lasts twelve idle hours: look at the row as it will be read in three days
    await t.db.updateTable("staff_users").set({ setup_code_expires_at: new Date(t.clock.now().getTime() - 1000) }).where("id", "=", created.body.staff.id).execute();
    expect((await find())?.hasPassword).toBe(false);
  });

  it("is refused for a deactivated account and for nobody", async () => {
    const off = await makeStaff(t, { role: "cashier", active: false });
    const res = await issueCode(off.row.id);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("conflict");
    expect((await staffRow(t, off.row.id)).password_hash).not.toBeNull();
    const missing = await issueCode(crypto.randomUUID());
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
  });
});

describe("the last admin", () => {
  let solo: TestApp;
  let first: TestClient;
  let firstId: string;

  beforeAll(async () => {
    solo = await createTestApp();
    const signedIn = await signedInAdmin(solo, { name: "Única Admin" });
    first = signedIn.client;
    firstId = signedIn.row.id;
  });

  afterAll(() => solo.close());

  const activeAdmins = async () => (await solo.db.selectFrom("staff_users").select("id").where("role", "=", "admin").where("active", "=", true).execute()).map((row) => row.id);

  it("cannot be deactivated, demoted or left without a password", async () => {
    for (const res of [await update(firstId, { active: false }, first), await update(firstId, { role: "cashier", storeIds: ["calle-93"] }, first), await issueCode(firstId, first)]) {
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("conflict");
    }
    const row = await staffRow(solo, firstId);
    expect(row).toMatchObject({ role: "admin", active: true });
    expect(row.password_hash).not.toBeNull();
    // anything else about them can still change
    expect((await update(firstId, { name: "Única Admin Renombrada" }, first)).status).toBe(200);
    expectPastTheDoor(await first.get("/admin/staff"));
  });

  it("an admin who has not set a password yet does not count as the one who stays", async () => {
    const second = await create({ username: "segunda", name: "Segunda Admin", role: "admin", storeIds: [] }, first);
    expect(second.status).toBe(201);
    expect(await activeAdmins()).toHaveLength(2);
    expect((await update(firstId, { active: false }, first)).error?.code).toBe("conflict");

    // once the second one can sign in, the first may leave, and is then out of the panel
    await solo.db.updateTable("staff_users").set({ password_hash: await solo.hasher.hash("la clave de la segunda 42"), must_change_password: false, setup_code_hash: null, setup_code_expires_at: null }).where("id", "=", second.body.staff.id).execute();
    const secondClient = await staffClient(solo, second.body.staff.id, null);
    // a code for the first is fine now: somebody else can still let people in
    const demoted = await update(firstId, { role: "store_lead", storeIds: ["calle-93"], cedula: randomCedula() }, first);
    expect(demoted.status).toBe(200);
    const refused = await first.get("/admin/staff");
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("forbidden");

    // and now the second is the last
    expect(await activeAdmins()).toEqual([second.body.staff.id]);
    expect((await update(second.body.staff.id, { active: false }, secondClient)).error?.code).toBe("conflict");
    expect((await issueCode(second.body.staff.id, secondClient)).error?.code).toBe("conflict");
    expect((await issueCode(firstId, secondClient)).status).toBe(201);
  });

  it("two admins switching each other off at the same moment leave one", async () => {
    const pair = await createTestApp();
    try {
      const a = await signedInAdmin(pair);
      const b = await signedInAdmin(pair);
      for (let round = 0; round < 3; round += 1) {
        const answers = await Promise.all([update(b.row.id, { active: false }, a.client), update(a.row.id, { active: false }, b.client)]);
        const statuses = answers.map((res) => res.status).sort();
        expect(statuses[0]).toBe(200);
        // the loser was refused by the rule, or was already signed out by the winner
        expect([401, 409]).toContain(statuses[1]);
        const left = await pair.db.selectFrom("staff_users").select("id").where("role", "=", "admin").where("active", "=", true).execute();
        expect(left).toHaveLength(1);
        // put both back for the next round
        await pair.db.updateTable("staff_users").set({ active: true, deactivated_at: null }).where("id", "in", [a.row.id, b.row.id]).execute();
        a.client = await staffClient(pair, a.row.id, null);
        b.client = await staffClient(pair, b.row.id, null);
      }
    } finally {
      await pair.close();
    }
  });
});
