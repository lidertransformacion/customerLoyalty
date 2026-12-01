import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROUTES, type RouteDef, type RouteId } from "@/src/contract/api";

import { createTestApp, type TestApp, type TestClient, type TestResponse } from "../helpers/app";
import { PENDING_ROUTES } from "../helpers/pending";
import { makeCounterRedemption, makeInviteCode, makeMember, makePilotStore, makePurchase, makeStaff, memberClient, staffClient } from "../helpers/factories";
import { signedInAdmin } from "./helpers";

/**
 * Who may use the panel, with requests that are VALID: the generated matrix (`test/authz.test.ts`)
 * sends empty bodies, which proves the door but leaves "it was refused for the body" possible.
 * Here every admin route gets a request an admin can really make. A cashier, a lead, a member and
 * nobody at all are turned away, nothing in the database moves, and then the admin makes the very
 * same requests and they all go through.
 */

type Call = { path: string; body?: unknown; query?: Record<string, string> };

let t: TestApp;
let calls: Record<string, Call>;

const adminRoutes = (Object.entries(ROUTES) as [RouteId, RouteDef][]).filter(([, route]) => route.module === "admin");

function send(client: TestClient, id: RouteId, options: { bare?: boolean } = {}): Promise<TestResponse> {
  const route: RouteDef = ROUTES[id];
  const call = calls[id];
  if (!call) throw new Error(`no request for ${id}`);
  const requestOptions = { ...(route.idempotent ? { idempotencyKey: true as const } : {}), ...(call.query ? { query: call.query } : {}), ...options };
  if (route.method === "GET") return client.get(call.path, requestOptions);
  if (route.method === "POST") return client.post(call.path, call.body, requestOptions);
  if (route.method === "PUT") return client.put(call.path, call.body, requestOptions);
  if (route.method === "PATCH") return client.patch(call.path, call.body, requestOptions);
  return client.delete(call.path, requestOptions);
}

/** Everything a refused request could have touched, as one comparable value. */
async function snapshot(): Promise<string> {
  const tables = ["members", "purchases", "cereza_ledger", "staff_users", "staff_stores", "invite_codes", "feature_flags", "stores", "policies", "audit_log", "member_contacts", "redemptions", "reward_values"] as const;
  const state: Record<string, unknown> = {};
  for (const table of tables) state[table] = await t.db.selectFrom(table).selectAll().execute();
  // sessions: only what a refusal could change (who is signed out), not the sliding timestamps
  state.sessions = await t.db.selectFrom("sessions").select(["id", "revoked_at"]).orderBy("id").execute();
  return JSON.stringify(state, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
}

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  const member = await makeMember(t, { name: "Miembro Del Panel", cerezas: 200 });
  const cashier = await makeStaff(t, { role: "cashier", storeIds: ["calle-93"] });
  const purchase = await makePurchase(t, member.row.id, { staffId: cashier.row.id, amountCop: 30_000 });
  const inviteCode = await makeInviteCode(t, { code: "PANEL-01" });
  const invite = await t.db.selectFrom("invite_codes").select("id").where("code", "=", inviteCode).executeTakeFirstOrThrow();
  // a reward handed over at the till, for the admin's void
  const redeemer = await makeMember(t, { name: "Canje Del Panel", verificationLevel: 1, cerezas: 300 });
  const handedOver = await makeCounterRedemption(t, redeemer.row.id, { staffId: cashier.row.id });

  calls = {
    "admin.searchMembers": { path: "/admin/members/search", body: { cedula: member.cedula } },
    "admin.getMember": { path: `/admin/members/${member.row.id}` },
    "admin.adjustMember": { path: `/admin/members/${member.row.id}/adjustments`, body: { delta: 500, reason: "Un regalo que nadie autorizó" } },
    "admin.setMemberStatus": { path: `/admin/members/${member.row.id}/status`, body: { status: "suspended", reason: "Porque sí, sin motivo real" } },
    "admin.updateMember": { path: `/admin/members/${member.row.id}`, body: { isTest: true } },
    "admin.listPurchases": { path: "/admin/purchases", query: { memberId: member.row.id } },
    "admin.reversePurchase": { path: `/admin/purchases/${purchase.purchase.id}/reverse`, body: { reason: "refund" } },
    "admin.listRedemptions": { path: "/admin/redemptions" },
    "admin.listStaff": { path: "/admin/staff" },
    "admin.createStaff": { path: "/admin/staff", body: { username: "colado", name: "Admin Colado", role: "admin", storeIds: [] } },
    "admin.updateStaff": { path: `/admin/staff/${cashier.row.id}`, body: { role: "admin" } },
    "admin.issueStaffSetupCode": { path: `/admin/staff/${cashier.row.id}/setup-code` },
    "admin.listInviteCodes": { path: "/admin/invite-codes" },
    "admin.createInviteCode": { path: "/admin/invite-codes", body: { code: "COLADOS-99", label: "Para mis amigos", maxUses: 1000 } },
    "admin.updateInviteCode": { path: `/admin/invite-codes/${invite.id}`, body: { maxUses: 9999 } },
    "admin.listFlags": { path: "/admin/flags" },
    "admin.setFlag": { path: "/admin/flags/maintenance", body: { enabled: true } },
    "admin.listStores": { path: "/admin/stores" },
    "admin.createStore": { path: "/admin/stores", body: { id: "mi-casa", name: "Mi Casa", city: "Bogotá", pilot: true } },
    "admin.updateStore": { path: "/admin/stores/zona-g", body: { pilot: true } },
    "admin.listPolicies": { path: "/admin/policies" },
    "admin.publishPolicy": { path: "/admin/policies", body: { version: "falsa-1", dataPolicyUrl: "https://example.test/datos", termsUrl: "https://example.test/terminos" } },
    "admin.listAudit": { path: "/admin/audit" },
    "admin.summary": { path: "/admin/summary" },
    // 0002
    "admin.overview": { path: "/admin/analytics/overview", query: { storeId: "calle-93" } },
    "admin.loyalty": { path: "/admin/analytics/loyalty", query: { storeId: "calle-93" } },
    "admin.points": { path: "/admin/analytics/points" },
    "admin.composition": { path: "/admin/analytics/members" },
    "admin.operations": { path: "/admin/analytics/operations" },
    "admin.listMembers": { path: "/admin/members/list", body: { filters: { q: "miembro panel" }, sort: "name_asc" } },
    "admin.exportMembers": { path: "/admin/members/export", body: { reason: "Revisión mensual del piloto" } },
    "admin.voidRedemption": { path: `/admin/redemptions/${handedOver.id}/void`, body: { reason: "wrong_member" } },
    "admin.listRewardValues": { path: "/admin/rewards" },
    "admin.setRewardValue": { path: "/admin/rewards/cappuccino", body: { menuPriceCop: 1000, costCop: null, reason: "Un precio que nadie autorizó" } },
  };
});

afterAll(() => t.close());

describe("the panel is for admins", () => {
  it("there is a real request here for every admin route of the contract", () => {
    expect(adminRoutes).toHaveLength(34);
    expect(Object.keys(calls).sort()).toEqual(adminRoutes.map(([id]) => id).sort());
    for (const [, route] of adminRoutes) expect(route.roles).toEqual(["admin"]);
  });

  it.each(["cashier", "store_lead"] as const)("a %s is refused on every route, with or without a store, and nothing moves", async (role) => {
    const person = await makeStaff(t, { role, storeIds: ["calle-93"] });
    const atStore = await staffClient(t, person.row.id, "calle-93");
    const noStore = await staffClient(t, person.row.id, null);
    const before = await snapshot();
    for (const [id] of adminRoutes) {
      for (const client of [atStore, noStore]) {
        const res = await send(client, id);
        expect(res.status, `${role} on ${id}`).toBe(403);
        expect(res.error?.code, `${role} on ${id}`).toBe("forbidden");
        expect(res.text).not.toMatch(/Miembro Del Panel|setupCode|PANEL-01/);
      }
    }
    expect(await snapshot()).toBe(before);
  });

  it("nobody and a member are 401 on every route, and nothing moves", async () => {
    const member = await memberClient(t, (await makeMember(t)).row.id);
    const before = await snapshot();
    for (const [id] of adminRoutes) {
      for (const client of [t.client(), member]) {
        const res = await send(client, id);
        expect(res.status, id).toBe(401);
        expect(res.error?.code, id).toBe("unauthenticated");
      }
    }
    expect(await snapshot()).toBe(before);
  });

  it("an admin who has not set their own password, or was switched off, gets nowhere either", async () => {
    const pending = await makeStaff(t, { role: "admin", mustChangePassword: true });
    const pendingClient = await staffClient(t, pending.row.id, null);
    const off = await makeStaff(t, { role: "admin" });
    const offClient = await staffClient(t, off.row.id, null);
    await t.db.updateTable("staff_users").set({ active: false }).where("id", "=", off.row.id).execute();
    const before = await snapshot();
    for (const [id] of adminRoutes) {
      const first = await send(pendingClient, id);
      expect(first.status, id).toBe(403);
      expect(first.error?.code, id).toBe("password_change_required");
      expect((await send(offClient, id)).status, id).toBe(401);
    }
    expect(await snapshot()).toBe(before);
  });

  it("an admin's write from another site (no Origin, no CSRF header) is refused", async () => {
    const admin = await signedInAdmin(t);
    const before = await snapshot();
    for (const [id, route] of adminRoutes) {
      if (route.method === "GET") continue;
      const res = await send(admin.client, id, { bare: true });
      expect(res.status, id).toBe(403);
      expect(res.error?.code, id).toBe("csrf_failed");
    }
    expect(await snapshot()).toBe(before);
  });

  it("and the very same requests, made by an admin, all go through", async () => {
    const admin = await signedInAdmin(t);
    // maintenance last: once it is on, it would stop the other writes
    const ordered = [...adminRoutes.filter(([id]) => id !== "admin.setFlag"), ...adminRoutes.filter(([id]) => id === "admin.setFlag")];
    for (const [id, route] of ordered) {
      // a route of this round still without its handler answers 501 behind the door
      if (PENDING_ROUTES.includes(id) && t.app.contractRoutes.get(id)?.implemented !== true) continue;
      const res = await send(admin.client, id);
      expect(res.status, `${id}: ${res.error?.code ?? ""} ${JSON.stringify(res.error?.fields ?? {})}`).toBe(route.status);
    }
    expect((await t.db.selectFrom("feature_flags").select("enabled").where("key", "=", "maintenance").executeTakeFirstOrThrow()).enabled).toBe(true);
    expect((await t.db.selectFrom("stores").select("pilot").where("id", "=", "mi-casa").executeTakeFirstOrThrow()).pilot).toBe(true);
  });
});
