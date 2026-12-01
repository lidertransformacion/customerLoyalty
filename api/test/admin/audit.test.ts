import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AuditRow, Page } from "@/src/contract/api";

import { audit } from "../../src/lib/audit";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, randomCedula, type TestMember } from "../helpers/factories";
import { auditCount, auditRows, signedInAdmin, type SignedInAdmin } from "./helpers";

/**
 * Reading the audit log. One admin (`writer`) does things; another (`reader`) reads the log, so
 * the reader's own "viewed" lines never mix with what the tests count.
 */

let t: TestApp;
let writer: SignedInAdmin;
let reader: SignedInAdmin;
let member: TestMember;
const CEDULA = randomCedula();

const read = (query: Record<string, string> = {}, who: SignedInAdmin = reader) => who.client.get<Page<AuditRow>>("/admin/audit", { query });

beforeAll(async () => {
  t = await createTestApp();
  writer = await signedInAdmin(t, { name: "Auditada Uno" });
  reader = await signedInAdmin(t, { name: "Lectora Dos" });
  member = await makeMember(t, { name: "Nombre Que No Va Al Registro", cedula: CEDULA, cerezas: 100 });

  expect((await writer.client.patch("/admin/stores/calle-93", { pilot: true })).status).toBe(200);
  expect((await writer.client.put("/admin/flags/wallet", { enabled: true })).status).toBe(200);
  expect((await reader.client.post("/admin/invite-codes", { label: "Hecho por la lectora", maxUses: 3 })).status).toBe(201);
  expect((await writer.client.post(`/admin/members/${member.row.id}/adjustments`, { delta: 25, reason: "Ajuste para el registro" }, { idempotencyKey: true })).status).toBe(201);
  expect((await writer.client.post(`/admin/members/${member.row.id}/status`, { status: "suspended", reason: "Suspensión para el registro" })).status).toBe(200);
  expect((await writer.client.post("/admin/members/search", { cedula: CEDULA })).status).toBe(200);
  // something a member did, and something nobody did
  await audit(t.db, { action: "member.login", actor: { type: "member", id: member.row.id }, target: { type: "member", id: member.row.id } });
  await audit(t.db, { action: "redemption.expired", actor: { type: "system" }, target: { type: "redemption", id: crypto.randomUUID() }, details: { memberId: member.row.id, cost: 150 } });
});

afterAll(() => t.close());

describe("reading the audit log", () => {
  it("is newest first and says who did what to what, staff by name and members by id only", async () => {
    const res = await read();
    expect(res.status).toBe(200);
    const ids = res.body.items.map((row) => BigInt(row.id));
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)));
    expect(res.body.items.map((row) => row.action)).toEqual([
      "redemption.expired",
      "member.login",
      "admin.member_searched",
      "member.status_changed",
      "member.adjusted",
      "invite_code.created",
      "flag.updated",
      "store.updated",
    ]);
    expect(res.body.nextCursor).toBeNull();

    const adjusted = res.body.items[4];
    expect(adjusted).toMatchObject({
      actorType: "staff",
      actorId: writer.row.id,
      actorName: "Auditada Uno",
      actorRole: "admin",
      action: "member.adjusted",
      targetType: "member",
      targetId: member.row.id,
      storeId: null,
      details: { delta: 25, balanceAfter: 125, reason: "Ajuste para el registro" },
    });
    expect(adjusted?.requestId).toBeTruthy();
    expect(new Date(adjusted?.at ?? "").getTime()).toBeGreaterThan(Date.now() - 3_600_000);
    expect(res.body.items[7]).toMatchObject({ action: "store.updated", storeId: "calle-93", targetType: "store", targetId: "calle-93" });
    expect(res.body.items[1]).toMatchObject({ actorType: "member", actorId: member.row.id, actorName: null, actorRole: null });
    expect(res.body.items[0]).toMatchObject({ actorType: "system", actorId: null, actorName: null, actorRole: null, requestId: null });

    // the log holds references, never the person
    for (const secret of [CEDULA, "Nombre Que No Va Al Registro", "ip_prefix", "ipPrefix"]) expect(res.text).not.toContain(secret);
  });

  it("filters by actor, action, target, store and time", async () => {
    const actions = async (query: Record<string, string>) => (await read(query)).body.items.map((row) => row.action);
    expect(await actions({ action: "flag.updated" })).toEqual(["flag.updated"]);
    expect(await actions({ actorId: writer.row.id })).toEqual(["admin.member_searched", "member.status_changed", "member.adjusted", "flag.updated", "store.updated"]);
    expect(await actions({ actorId: member.row.id })).toEqual(["member.login"]);
    expect(await actions({ targetType: "member", targetId: member.row.id })).toEqual(["member.login", "admin.member_searched", "member.status_changed", "member.adjusted"]);
    expect(await actions({ targetType: "flag" })).toEqual(["flag.updated"]);
    expect(await actions({ targetType: "flag", targetId: "redeem" })).toEqual([]);
    expect(await actions({ storeId: "calle-93" })).toEqual(["store.updated"]);
    expect(await actions({ actorId: writer.row.id, action: "member.adjusted", targetId: member.row.id })).toEqual(["member.adjusted"]);

    const hour = 3_600_000;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    expect(await actions({ from: at(-hour), to: at(hour), action: "store.updated" })).toEqual(["store.updated"]);
    expect(await actions({ to: at(-hour) })).toEqual([]);
    expect(await actions({ from: at(hour) })).toEqual([]);
    // an offset is the same instant
    expect(await actions({ from: at(-hour).replace("Z", "+00:00"), action: "flag.updated" })).toEqual(["flag.updated"]);
  });

  it("pages by an opaque cursor without skipping or repeating, while new lines keep arriving", async () => {
    const whole = (await read({ actorId: writer.row.id })).body.items.map((row) => row.id);
    expect(whole).toHaveLength(5);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res: Awaited<ReturnType<typeof read>> = await read({ actorId: writer.row.id, limit: "2", ...(cursor ? { cursor } : {}) });
      expect(res.status).toBe(200);
      seen.push(...res.body.items.map((row) => row.id));
      cursor = res.body.nextCursor;
      // a line written between two pages does not move the next page
      await audit(t.db, { action: "staff.logout", actor: { type: "staff", id: reader.row.id, role: "admin" } });
    } while (cursor && seen.length < 20);
    expect(seen).toEqual(whole);
  });

  it("reading is itself written down, after the page: a page never lists its own line", async () => {
    const before = await auditCount(t, "admin.audit_viewed");
    const res = await read({ action: "admin.audit_viewed", limit: "200" });
    expect(await auditCount(t, "admin.audit_viewed")).toBe(before + 1);
    expect(res.body.items).toHaveLength(before);
    const line = (await auditRows(t, "admin.audit_viewed")).at(-1);
    expect(line).toMatchObject({ actor_id: reader.row.id, actor_role: "admin", details: { filters: { action: "admin.audit_viewed", limit: 200 }, results: before } });
    expect(BigInt(line?.id ?? "0")).toBeGreaterThan(BigInt(res.body.items[0]?.id ?? "0"));

    // what was typed as a target id is not copied into the log
    await read({ targetType: "member", targetId: CEDULA });
    const typed = (await auditRows(t, "admin.audit_viewed")).at(-1);
    expect(typed?.details).toEqual({ filters: { targetType: "member" }, results: 0 });
    expect(JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute())).not.toContain(CEDULA);
  });

  it("refuses a filter it cannot read", async () => {
    const bad: [Record<string, string>, string][] = [
      [{ action: "member.hacked" }, "query.action"],
      [{ actorId: "admin" }, "query.actorId"],
      [{ targetType: "Member; drop table" }, "query.targetType"],
      [{ storeId: "Calle 93" }, "query.storeId"],
      [{ from: "ayer" }, "query.from"],
      [{ from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" }, "query.from"],
      [{ limit: "500" }, "query.limit"],
      [{ cursor: "abc" }, "query.cursor"],
      [{ cursor: Buffer.from(JSON.stringify(["1; drop table audit_log"])).toString("base64url") }, "query.cursor"],
      [{ cursor: Buffer.from(JSON.stringify([12])).toString("base64url") }, "query.cursor"],
      [{ cedula: CEDULA }, "query.cedula"],
    ];
    for (const [query, field] of bad) {
      const res = await read(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
      expect(res.error?.fields, JSON.stringify(query)).toHaveProperty([field]);
      expect(res.text).not.toContain(CEDULA);
    }
  });
});
