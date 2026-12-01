import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MEMBER_LIST_SORTS, type AdminMemberExportResponse, type AdminMemberListResponse, type AdminMemberListRow, type MemberListSort } from "@/src/contract/api";
import { MEMBER_EXPORTS_PER_HOUR } from "@/src/data/rules";

import { businessDate, startOfBusinessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeContact, makeCounterRedemption, makeMember, makePilotStore, makePurchase, makeStaff, type TestMember } from "../helpers/factories";
import { auditRows, auditText, dotted, signedInAdmin } from "./helpers";

/**
 * The whole member list (`POST /admin/members/list`) and its CSV (`POST /admin/members/export`):
 * every filter and sort, keyset pages that hold while rows arrive, the name search, and what never
 * leaves: a contact, a gender, a typed value in the audit log.
 */

let t: TestApp;
let admin: TestClient;
let laura: TestMember;
let pedro: TestMember;
let ana: TestMember;
let formula: TestMember;
let tomas: TestMember;
const LAURA_EMAIL = "laura.gomez@example.test";
const ANA_PHONE = "+573001234567";

const HOUR = 3_600_000;
let day: (n: number) => string;
const noon = (date: string) => new Date(startOfBusinessDate(date).getTime() + 12 * HOUR);

const list = (body: unknown) => admin.post<AdminMemberListResponse>("/admin/members/list", body);
const names = (items: AdminMemberListRow[]) => items.map((item) => item.name).sort();

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  admin = (await signedInAdmin(t, { name: "Admin De La Lista" })).client;
  const cashier = await makeStaff(t, { role: "cashier", storeIds: ["calle-93", "zona-g"] });
  const T = businessDate(t.clock.now());
  day = (n: number) => businessDate(new Date(startOfBusinessDate(T).getTime() + 12 * HOUR - n * 24 * HOUR));

  laura = await makeMember(t, { name: "Laura Gómez", homeStoreId: "calle-93", verificationLevel: 1, cerezas: 500 });
  pedro = await makeMember(t, { name: "Pedro Muñoz", homeStoreId: "zona-g", cerezas: 100 });
  ana = await makeMember(t, { name: "Ana-María Rojas", cerezas: 50 });
  formula = await makeMember(t, { name: '=HYPERLINK("http://x.test")', cerezas: 0 });
  tomas = await makeMember(t, { name: "Tomás Prueba", homeStoreId: "calle-93", isTest: true, cerezas: 10 });
  const gone = await makeMember(t, { name: "Borrado Persona", cerezas: 10 });
  await sql`UPDATE members SET created_at = ${noon(day(10))} WHERE id = ${laura.row.id}`.execute(t.db);
  await sql`UPDATE members SET created_at = ${noon(day(5))} WHERE id = ${pedro.row.id}`.execute(t.db);
  await sql`UPDATE members SET created_at = ${noon(day(2))} WHERE id = ${ana.row.id}`.execute(t.db);
  await sql`UPDATE members SET gender = 'woman', birth_year = 1990 WHERE id = ${laura.row.id}`.execute(t.db);

  await makeContact(t, laura.row.id, { kind: "email", value: LAURA_EMAIL });
  await makeContact(t, ana.row.id, { kind: "phone", value: ANA_PHONE });
  await makePurchase(t, laura.row.id, { staffId: cashier.row.id, storeId: "calle-93", amountCop: 30_000, at: noon(day(3)) });
  await makePurchase(t, laura.row.id, { staffId: cashier.row.id, storeId: "zona-g", amountCop: 20_000, at: noon(day(1)) });
  await makeCounterRedemption(t, laura.row.id, { staffId: cashier.row.id, rewardId: "invite" });
  await makePurchase(t, pedro.row.id, { staffId: cashier.row.id, storeId: "zona-g", amountCop: 10_000, at: noon(day(50)) });
  await sql`UPDATE members SET status = 'suspended' WHERE id = ${pedro.row.id}`.execute(t.db);
  expect((await admin.post(`/admin/members/${gone.row.id}/status`, { status: "deleted", reason: "Lo pidió por correo" })).status).toBe(200);
});

afterAll(() => t.close());

describe("the list", () => {
  it("lists the live members that are not test accounts, with their numbers, and no contact or gender", async () => {
    const res = await list({});
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(4);
    expect(res.body.nextCursor).toBeNull();
    expect(typeof res.body.tookMs).toBe("number");
    expect(names(res.body.items)).toEqual(names([{ name: "Laura Gómez" }, { name: "Pedro Muñoz" }, { name: "Ana-María Rojas" }, { name: '=HYPERLINK("http://x.test")' }] as AdminMemberListRow[]));
    const row = res.body.items.find((item) => item.id === laura.row.id);
    expect(row).toMatchObject({
      purchases: 2,
      purchaseAmountCop: 50_000,
      visitDays: 2,
      redemptions: 1,
      redeemedValueCop: 12_500,
      cerezasRedeemed: 150,
      topUpsCop: null,
      hasPhone: false,
      hasEmail: true,
      activity: "active",
      cedulaMasked: `•••• ${laura.cedula.slice(-4)}`,
      level: "rumbo",
    });
    expect(row).not.toHaveProperty("visits");
    expect(res.text).not.toContain(LAURA_EMAIL);
    expect(res.text).not.toContain(ANA_PHONE);
    expect(res.text).not.toMatch(/woman|gender|birth|1990/);
    expect(res.text).not.toContain(laura.cedula);
  });

  it.each([
    [{ homeStoreId: "calle-93" }, ["Laura Gómez"]],
    [{ verificationLevels: [1] }, ["Laura Gómez"]],
    [{ statuses: ["suspended"] }, ["Pedro Muñoz"]],
    [{ activity: ["never"] }, ["Ana-María Rojas", '=HYPERLINK("http://x.test")']],
    [{ activity: ["active", "at_risk"] }, ["Laura Gómez", "Pedro Muñoz"]],
    [{ hasContact: true }, ["Ana-María Rojas", "Laura Gómez"]],
    [{ hasContact: false }, ["Pedro Muñoz", '=HYPERLINK("http://x.test")']],
    [{ hasRedeemed: true }, ["Laura Gómez"]],
    [{ hasRedeemed: false }, ["Ana-María Rojas", "Pedro Muñoz", '=HYPERLINK("http://x.test")']],
    [{ minCerezas: 100 }, ["Laura Gómez", "Pedro Muñoz"]],
    [{ includeTest: true, homeStoreId: "calle-93" }, ["Laura Gómez", "Tomás Prueba"]],
  ])("filters by %j", async (filters, expected) => {
    const res = await list({ filters });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(names(res.body.items)).toEqual([...expected].sort());
    expect(res.body.total).toBe(expected.length);
  });

  it("filters by the date of sign-up, in Bogotá", async () => {
    expect(names((await list({ filters: { joinedTo: day(6) } })).body.items)).toEqual(["Laura Gómez"]);
    expect(names((await list({ filters: { joinedFrom: day(5), joinedTo: day(2) } })).body.items)).toEqual(["Ana-María Rojas", "Pedro Muñoz"]);
    expect((await list({ filters: { joinedFrom: day(2), joinedTo: day(5) } })).error?.fields).toEqual({ "filters.joinedFrom": "out_of_range" });
  });

  it("finds a name by its words in any order, without accents, inside hyphens; `%` and `_` are nothing special", async () => {
    const search = async (q: string) => names((await list({ filters: { q } })).body.items);
    expect(await search("gomez lau")).toEqual(["Laura Gómez"]);
    expect(await search("munoz")).toEqual(["Pedro Muñoz"]);
    expect(await search("MARIA")).toEqual(["Ana-María Rojas"]);
    expect(await search("ura")).toEqual(["Laura Gómez"]);
    expect(await search("lau%")).toEqual(["Laura Gómez"]);
    expect(await search("%%")).toEqual([]);
    expect(await search("__")).toEqual([]);
    // `_` separates two words, as a space does: "l" and "ura"
    expect(await search("l_ura")).toEqual(["Laura Gómez"]);
    expect((await list({ filters: { q: "a" } })).error?.fields).toEqual({ "filters.q": "too_short" });
    expect((await list({ filters: { q: "laura 1234" } })).error?.fields).toEqual({ "filters.q": "invalid" });
  });

  it("finds a whole cedula and a whole email exactly, never a part, and only one of the three at a time", async () => {
    const byCedula = await list({ filters: { cedula: dotted(laura.cedula) } });
    expect(byCedula.body.items.map((item) => item.id)).toEqual([laura.row.id]);
    expect((await list({ filters: { cedula: laura.cedula.slice(0, 8) } })).body.items).toEqual([]);
    expect((await list({ filters: { email: "  Laura.Gomez@EXAMPLE.test " } })).body.items.map((item) => item.id)).toEqual([laura.row.id]);
    expect((await list({ filters: { email: "laura.gomez@example" } })).status).toBe(400);
    expect((await list({ filters: { email: "gomez@example.test" } })).body.items).toEqual([]);
    expect((await list({ filters: { q: "laura", email: LAURA_EMAIL } })).error?.fields).toEqual({ filters: "invalid" });
  });

  it("leaves an audit row with how and how many, never what was typed", async () => {
    await list({ filters: { q: "gomez lau" } });
    await list({ filters: { cedula: laura.cedula } });
    await list({ filters: { email: LAURA_EMAIL, hasRedeemed: true } });
    const rows = await auditRows(t, "admin.members_listed");
    expect(rows.at(-3)?.details).toMatchObject({ by: "name", results: 1, filters: ["q"] });
    expect(rows.at(-2)).toMatchObject({ target_type: "member", target_id: laura.row.id, details: { by: "document", results: 1 } });
    expect(rows.at(-1)).toMatchObject({ target_id: laura.row.id, details: { by: "contact", filters: ["email", "hasRedeemed"] } });
    const text = await auditText(t);
    expect(text).not.toMatch(/gomez|lau\b/i);
    expect(text).not.toContain(laura.cedula);
    expect(text).not.toContain(LAURA_EMAIL);
  });
});

describe("sorts and pages", () => {
  const keyOf: Partial<Record<MemberListSort, (row: AdminMemberListRow) => number>> = {
    created_desc: (row) => -Date.parse(row.createdAt),
    created_asc: (row) => Date.parse(row.createdAt),
    cerezas_desc: (row) => -row.cerezas,
    last_purchase_desc: (row) => -(row.lastPurchaseAt ? Date.parse(row.lastPurchaseAt) : Number.NEGATIVE_INFINITY),
    purchases_desc: (row) => -row.purchases,
    amount_desc: (row) => -row.purchaseAmountCop,
    redeemed_desc: (row) => -row.cerezasRedeemed,
  };

  it.each(MEMBER_LIST_SORTS)("%s: in order, and the same rows one at a time as all at once", async (sort) => {
    const all = await list({ sort, limit: 200 });
    expect(all.status).toBe(200);
    const key = keyOf[sort];
    if (key) {
      const keys = all.body.items.map(key);
      expect(keys).toEqual([...keys].sort((a, b) => a - b));
    } else {
      expect(all.body.items.map((item) => item.name)).toEqual(["Ana-María Rojas", '=HYPERLINK("http://x.test")', "Laura Gómez", "Pedro Muñoz"]);
    }
    const paged: string[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < 10; n += 1) {
      const res: { body: AdminMemberListResponse } = await list({ sort, limit: 1, ...(cursor ? { cursor } : {}) });
      paged.push(...res.body.items.map((item) => item.id));
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(paged).toEqual(all.body.items.map((item) => item.id));
  });

  it("a page holds while members arrive, and a cursor is refused with another sort or when it was not ours", async () => {
    const first = await list({ sort: "created_desc", limit: 2 });
    const newcomer = await makeMember(t, { name: "Recién Llegada", cerezas: 0 });
    const second = await list({ sort: "created_desc", limit: 2, cursor: first.body.nextCursor });
    const seen = [...first.body.items, ...second.body.items].map((item) => item.id);
    expect(new Set(seen).size).toBe(4);
    expect(seen).not.toContain(newcomer.row.id);
    expect(second.body.total).toBeNull();

    expect((await list({ sort: "name_asc", cursor: first.body.nextCursor })).error?.fields).toEqual({ cursor: "invalid" });
    expect((await list({ cursor: "no-es-nuestro" })).error?.fields).toEqual({ cursor: "invalid" });
    const forged = Buffer.from(JSON.stringify(["created_desc", "mañana", crypto.randomUUID()])).toString("base64url");
    expect((await list({ cursor: forged })).error?.fields).toEqual({ cursor: "invalid" });
    expect((await list({ limit: 201 })).status).toBe(400);
  });
});

describe("the CSV", () => {
  it("is the list as a spreadsheet: BOM, `;`, CRLF, no contact, no gender, formulas neutralised", async () => {
    const res = await admin.post<AdminMemberExportResponse>("/admin/members/export", { sort: "name_asc", reason: "Revisión del piloto" });
    expect(res.status).toBe(200);
    expect(res.body.filename).toMatch(/^brujula-clientes-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.body.truncated).toBe(false);
    const lines = res.body.csv.split("\r\n");
    expect(lines[0]?.startsWith("﻿ID;Nombre;Cédula;Sede;Nivel;")).toBe(true);
    expect(res.body.rows).toBe(5);
    expect(lines).toHaveLength(7);
    expect(res.body.csv).toContain(`'=HYPERLINK(""http://x.test"")`);
    const lauraLine = lines.find((line) => line.includes("Laura Gómez")) ?? "";
    expect(lauraLine).toContain(`•••• ${laura.cedula.slice(-4)};Calle 93`);
    expect(lauraLine).toMatch(/;No;Sí;/);
    expect(res.body.csv).not.toContain(LAURA_EMAIL);
    expect(res.body.csv).not.toContain(ANA_PHONE);
    expect(res.body.csv).not.toMatch(/woman|1990|Mujer/);
    expect(res.body.csv).not.toContain("Tomás Prueba");

    const rows = await auditRows(t, "admin.members_exported");
    expect(rows.at(-1)?.details).toMatchObject({ rows: 5, truncated: false, reason: "Revisión del piloto", filters: [], sort: "name_asc" });
  });

  it("asks for a reason, refuses one with a cedula, and allows ten exports an hour", async () => {
    const other = await signedInAdmin(t, { name: "Admin Exportadora" });
    expect((await other.client.post("/admin/members/export", { reason: "" })).status).toBe(422);
    expect((await other.client.post("/admin/members/export", { reason: `Pedido de ${laura.cedula}` })).status).toBe(400);
    for (let n = 0; n < MEMBER_EXPORTS_PER_HOUR; n += 1) {
      expect((await other.client.post("/admin/members/export", { reason: "Una más del día" })).status).toBe(200);
    }
    const refused = await other.client.post("/admin/members/export", { reason: "Una más del día" });
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("rate_limited");
    // somebody else is not held back by it
    expect((await admin.post("/admin/members/export", { reason: "La mía sí pasa" })).status).toBe(200);
  });
});
