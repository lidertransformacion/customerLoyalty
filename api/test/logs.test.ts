import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, CSRF_HEADER } from "@/src/contract/api";

import { safeError } from "../src/app";
import { createTestApp, type TestApp } from "./helpers/app";
import { createTestDatabase } from "./helpers/db";
import { TEST_ORIGIN } from "./helpers/env";
import { makeMember, makeStaff, memberClient, staffClient } from "./helpers/factories";

let t: TestApp;

const CEDULA = "1032456789";
const PASSWORD = "mi clave secreta 2026";
const CODE = "K7M2Q9";
const PROOF = "p".repeat(43);
const TOKEN = "turnstile-token-very-secret";

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

describe("logs", () => {
  it("are one JSON object per line, with the request id, the route pattern, the status and the time", async () => {
    const res = await t.client().get("/config");
    const line = t.logs.find((entry) => entry.requestId === res.headers["x-request-id"] && entry.msg === "request");
    expect(line).toMatchObject({ level: 30, service: "loyalty-api", method: "GET", route: "/api/v1/config", status: 200 });
    expect(typeof line?.ms).toBe("number");
  });

  it("never contain a body, a cedula, a password, a code, a cookie or a token", async () => {
    const member = await makeMember(t, { cedula: CEDULA, password: PASSWORD });
    const client = await memberClient(t, member.row.id);
    const sessionToken = [...client.cookies.values()][0] ?? "";
    const staff = await staffClient(t, (await makeStaff(t, { role: "store_lead" })).row.id);
    const staffToken = [...staff.cookies.values()][0] ?? "";
    const counterToken = t.ctx.tokens.issueCounterToken(member.row.id, new Date()).token;

    await t.client().post("/auth/signup", { name: "Laura Gómez Secreta", phone: "+573001234567", phoneProof: PROOF, inviteCode: "AMIGOS-93" });
    await t.client().post("/auth/code", { phone: "3001234567", country: "CO", turnstileToken: TOKEN });
    await t.client().post("/auth/code/login", { phone: "3001234567", code: CODE });
    await t.client().post("/auth/signup", { name: "Laura Gómez Secreta", cedula: CEDULA, password: PASSWORD, inviteCode: "AMIGOS-93" });
    await client.post("/me/reauth", { code: CODE });
    await client.post("/me/contacts/phone/code", { phone: "+573001234567" });
    await client.post("/me/contacts", { kind: "phone", value: "+573001234567", code: CODE });
    await staff.post("/counter/members/resolve", { token: counterToken });
    await staff.post("/counter/members/resolve", { cedula: CEDULA });
    await client.post("/me/reauth/code", { locale: "es" });
    // a broken body, a wrong content type and a query string with something that looks personal
    await t.app.inject({ method: "POST", url: `${API_PREFIX}/auth/code/login`, payload: `{"phone":"3001234567","code":"${CODE}"`, headers: { origin: TEST_ORIGIN, [CSRF_HEADER]: "1", "content-type": "application/json" } });
    await t.app.inject({ method: "POST", url: `${API_PREFIX}/auth/code/login`, payload: `phone=3001234567&code=${CODE}`, headers: { origin: TEST_ORIGIN, [CSRF_HEADER]: "1", "content-type": "application/x-www-form-urlencoded" } });
    await client.get("/me/home", { query: { since: "12", cedula: CEDULA } });
    await t.client().get(`/nope/${CEDULA}`, { headers: { authorization: `Bearer ${sessionToken}` } });

    const text = t.logText();
    expect(text.length).toBeGreaterThan(500);
    for (const secret of [CEDULA, PASSWORD, CODE, PROOF, TOKEN, sessionToken, staffToken, counterToken, "Laura Gómez Secreta", "3001234567", "AMIGOS-93", "Bearer"]) {
      expect(text.includes(secret), `the logs contain ${secret.slice(0, 12)}…`).toBe(false);
    }
    expect(text).not.toMatch(/"(body|headers|cookie|cookies|authorization|password|cedula|phone|code|phoneProof|turnstileToken)":/);
  });

  it("log the route pattern, never the path or the query string as they were typed", async () => {
    const res = await t.client().get("/config", { query: { debug: "1", email: "laura@example.com" } });
    const line = t.logs.find((entry) => entry.requestId === res.headers["x-request-id"] && entry.msg === "request");
    expect(line?.route).toBe("/api/v1/config");
    expect(line).not.toHaveProperty("path");
    expect(line).not.toHaveProperty("url");
    expect(t.logText()).not.toContain("laura@example.com");

    const admin = await staffClient(t, (await makeStaff(t, { role: "admin" })).row.id);
    const member = await admin.get(`/admin/members/${CEDULA}`);
    const memberLine = t.logs.find((entry) => entry.requestId === member.headers["x-request-id"] && entry.msg === "request");
    expect(memberLine?.route).toBe("/api/v1/admin/members/:id");

    const page = await t.app.inject({ method: "GET", url: "/reset?c=K7M2Q9XW" });
    const pageLine = t.logs.find((entry) => entry.requestId === page.headers["x-request-id"] && entry.msg === "request");
    expect(pageLine).toMatchObject({ route: null, status: 404 });
  });

  it("say who acted by id, never by name", async () => {
    const member = await makeMember(t, { name: "Nombre Que No Debe Salir" });
    const client = await memberClient(t, member.row.id);
    const res = await client.get("/me");
    const line = t.logs.find((entry) => entry.requestId === res.headers["x-request-id"] && entry.msg === "request");
    expect(line?.memberId).toBe(member.row.id);
    const person = await makeStaff(t, { role: "cashier", name: "Cajero Que No Debe Salir" });
    const staff = await staffClient(t, person.row.id, "calle-93");
    const staffRes = await staff.get("/counter/today");
    const staffLine = t.logs.find((entry) => entry.requestId === staffRes.headers["x-request-id"] && entry.msg === "request");
    expect(staffLine).toMatchObject({ staffId: person.row.id, storeId: "calle-93" });
    expect(t.logText()).not.toContain("No Debe Salir");
  });

  it("a refusal is logged with its code at info; a real failure at error, without the driver's row details", async () => {
    const refused = await t.client().get("/me");
    const line = t.logs.find((entry) => entry.requestId === refused.headers["x-request-id"] && entry.msg === "request refused");
    expect(line).toMatchObject({ level: 30, errorCode: "unauthenticated", status: 401 });

    // as the owner: the service role (rightly) may not drop a table
    const ownerDatabase = await createTestDatabase({ role: "owner" });
    const broken = await createTestApp({ database: ownerDatabase });
    await broken.client().get("/config");
    await broken.db.schema.dropTable("feature_flags").execute();
    broken.ctx.flags.invalidate();
    broken.clock.advance(60_000);
    const failed = await broken.client().get("/config");
    expect(failed.status).toBe(500);
    expect(failed.error).toMatchObject({ code: "internal", message: "Something went wrong." });
    expect(failed.text).not.toContain("feature_flags");
    const errorLine = broken.logs.find((entry) => entry.msg === "request failed");
    expect(errorLine).toMatchObject({ level: 50, errorCode: "internal" });
    expect(JSON.stringify(errorLine)).toContain("feature_flags");
    // the SQLSTATE is there to read: under `code` it would be blanked with the reset codes
    expect(Object.keys(errorLine?.err as object).sort()).toEqual(["message", "pgCode", "stack", "type"]);
    expect((errorLine?.err as { pgCode: string }).pgCode).toBe("42P01");
    await broken.close();
    await ownerDatabase.drop();
  });

  it("a driver error that quotes a typed value is logged without the value", async () => {
    // what PostgreSQL says when a handler lets an unvalidated string reach a uuid column
    let caught: unknown;
    try {
      await sql`SELECT ${"1032456789"}::uuid`.execute(t.db);
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toContain("1032456789");
    const safe = safeError(caught);
    expect(safe).toMatchObject({ pgCode: "22P02", message: "invalid input syntax for type uuid" });
    expect(JSON.stringify(safe)).not.toContain("1032456789");
    // a network error keeps its code under a name that is not redacted either
    expect(safeError(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).toMatchObject({ errno: "ECONNREFUSED" });
  });
});
