import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ENFORCED_STAFF_ROLES, ROUTES, type EnforcedStaffRole, type RouteDef, type RouteId } from "@/src/contract/api";

import { createTestApp, type TestApp, type TestClient, type TestResponse } from "./helpers/app";
import { makeMember, makePilotStore, makeStaff, memberClient, setFlag, staffClient } from "./helpers/factories";

/**
 * The authorisation matrix, generated from the contract: every route, with no session, with a
 * member session, and with each staff role. A route added to `ROUTES` is covered the day it is
 * added, before its handler exists, and stays covered when the stub becomes real code.
 *
 * "Let through" means the request got past the door: whatever came next (501 from a stub, 400
 * for the empty body this test sends, 404 for a made-up id) is the handler's business.
 */

const DOOR_CODES = new Set(["unauthenticated", "forbidden", "store_scope", "store_required", "password_change_required", "csrf_failed"]);

const SAMPLE_ID = "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e";

function urlOf(route: RouteDef): string {
  return route.path.replace(":purpose", "personalisation").replace(":key", "wallet").replace(":id", SAMPLE_ID);
}

function call(client: TestClient, route: RouteDef): Promise<TestResponse> {
  const url = urlOf(route);
  const options = route.idempotent ? { idempotencyKey: true as const } : {};
  if (route.method === "GET") return client.get(url, options);
  if (route.method === "DELETE") return client.delete(url, options);
  const send = route.method === "POST" ? client.post : route.method === "PUT" ? client.put : client.patch;
  return send(url, {}, options);
}

function letThrough(res: TestResponse): boolean {
  return !(res.error && DOOR_CODES.has(res.error.code));
}

const routes = Object.entries(ROUTES) as [RouteId, RouteDef][];
const memberRoutes = routes.filter(([, route]) => route.access === "member");
const staffRoutes = routes.filter(([, route]) => route.access === "staff");
const publicRoutes = routes.filter(([, route]) => route.access === "public");

let t: TestApp;
let anonymous: TestClient;
let member: TestClient;
const staff = {} as Record<EnforcedStaffRole, TestClient>;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  // every flag on, so a 403 in this file can only be about who is asking
  await setFlag(t, "taste_questions", true);
  anonymous = t.client();
  member = await memberClient(t, (await makeMember(t, { verificationLevel: 1 })).row.id);
  for (const role of ENFORCED_STAFF_ROLES) {
    const person = await makeStaff(t, { role });
    staff[role] = await staffClient(t, person.row.id, "calle-93");
  }
});

afterAll(() => t.close());

describe("the matrix covers the whole contract", () => {
  it("every route is public, member or staff", () => {
    expect(memberRoutes.length + staffRoutes.length + publicRoutes.length).toBe(routes.length);
    expect(memberRoutes.length).toBeGreaterThan(10);
    expect(staffRoutes.length).toBeGreaterThan(30);
  });
});

describe("without a session", () => {
  it.each(memberRoutes)("%s is 401", async (_id, route) => {
    const res = await call(anonymous, route);
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("unauthenticated");
  });

  it.each(staffRoutes)("%s is 401", async (_id, route) => {
    const res = await call(anonymous, route);
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("unauthenticated");
  });

  it.each(publicRoutes)("%s is open", async (_id, route) => {
    expect(letThrough(await call(anonymous, route))).toBe(true);
  });
});

describe("with a member session", () => {
  it.each(memberRoutes)("%s is let through", async (_id, route) => {
    expect(letThrough(await call(member, route))).toBe(true);
  });

  it.each(staffRoutes)("%s is 401: a member is nobody on a staff route", async (_id, route) => {
    const res = await call(member, route);
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("unauthenticated");
  });
});

describe.each(ENFORCED_STAFF_ROLES)("as %s", (role) => {
  it.each(staffRoutes)("%s follows the contract", async (id, route) => {
    const res = await call(staff[role], route);
    const allowed = (route.roles ?? []).includes(role);
    if (allowed) {
      expect(letThrough(res), `${role} should be let through ${id}, got ${res.status} ${res.error?.code}`).toBe(true);
    } else {
      expect(res.status, `${role} must not reach ${id}`).toBe(403);
      expect(res.error?.code).toBe("forbidden");
    }
  });

  it.each(memberRoutes)("%s is 401: staff are nobody on a member route", async (_id, route) => {
    const res = await call(staff[role], route);
    expect(res.status).toBe(401);
  });
});

describe("what the contract promises, in words", () => {
  const rolesOf = (id: RouteId) => [...((ROUTES[id] as RouteDef).roles ?? [])].sort();

  it("only a lead or an admin marks the cedula as seen or verifies the identity in person", () => {
    expect(rolesOf("counter.idSeen")).toEqual(["admin", "store_lead"]);
    expect(rolesOf("counter.identityInPerson")).toEqual(["admin", "store_lead"]);
    // 29-Dec: no counter reset code and no member password route are left in the contract
    expect(Object.keys(ROUTES).filter((id) => /password/i.test(id) || /password/i.test((ROUTES[id as RouteId] as RouteDef).path))).toEqual(["staff.password"]);
  });

  it("a cashier searches and redeems with the member's code, but only a lead or an admin voids", () => {
    expect(rolesOf("counter.search")).toEqual(["admin", "cashier", "store_lead"]);
    expect(rolesOf("counter.redeem")).toEqual(["admin", "cashier", "store_lead"]);
    expect(rolesOf("counter.voidRedemption")).toEqual(["admin", "store_lead"]);
  });

  it("a cashier can resolve, register, reverse, hand over and see today, and nothing in /admin", () => {
    for (const id of ["counter.resolve", "counter.registerPurchase", "counter.reversePurchase", "counter.consumeRedemption", "counter.today"] as const) {
      expect(rolesOf(id)).toEqual(["admin", "cashier", "store_lead"]);
    }
    for (const [id, route] of staffRoutes) {
      if (route.path.startsWith("/admin")) expect(route.roles, id).toEqual(["admin"]);
    }
  });

  it("the comandas board is the counter's people at their store; only a lead or an admin sets the printer", () => {
    for (const id of ["orders.board", "orders.deliver", "orders.giveBack", "orders.cancel", "orders.print"] as const) {
      expect(rolesOf(id), id).toEqual(["admin", "cashier", "store_lead"]);
    }
    expect(rolesOf("orders.setPrinter")).toEqual(["admin", "store_lead"]);
    expect(ROUTES["orders.create"].access).toBe("member");
    expect(ROUTES["orders.mine"].access).toBe("member");
  });

  it("schema 17: the bookings board is the counter's people at their store; holding, listing and giving back a table is the member's", () => {
    expect(rolesOf("bookings.board")).toEqual(["admin", "cashier", "store_lead"]);
    for (const id of ["bookings.create", "bookings.mine", "bookings.cancel", "feedback.rateProduct", "feedback.myProductRatings"] as const) expect(ROUTES[id].access, id).toBe("member");
  });

  it("the routes that move value, the one that sends an order, the one that starts a top-up and the one that starts an identity check ask for an idempotency key", () => {
    expect(routes.filter(([, route]) => route.idempotent).map(([id]) => id).sort()).toEqual([
      "admin.adjustMember",
      "counter.redeem",
      "counter.registerPurchase",
      "identity.start",
      "me.createRedemption",
      "orders.create",
      "wallet.createTopup",
    ]);
  });

  it("schema 11: only a lead or an admin verifies an identity in person; the identity provider's webhook is public, the rest is the member's", () => {
    expect(rolesOf("counter.identityInPerson")).toEqual(["admin", "store_lead"]);
    expect(ROUTES["identity.webhook"].access).toBe("public");
    for (const id of ["identity.get", "identity.start", "identity.session", "identity.sandboxDecide"] as const) expect(ROUTES[id].access, id).toBe("member");
  });
});

describe("store scope", () => {
  const storeRoutes = staffRoutes.filter(([, route]) => route.store);

  it("every counter route, every route of the comandas board (schema 4), the store's feedback alerts (schema 6) and the bookings board (schema 17) act at a store", () => {
    expect(storeRoutes.map(([id]) => id).sort()).toEqual(
      staffRoutes.filter(([id]) => id.startsWith("counter.") || id.startsWith("orders.") || id.startsWith("feedback.") || id.startsWith("bookings.")).map(([id]) => id).sort(),
    );
  });

  it.each(storeRoutes)("%s is 409 store_required until the session chooses a store", async (_id, route) => {
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93"] });
    const client = await staffClient(t, person.row.id, null);
    const res = await call(client, route);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("store_required");
  });

  it.each(storeRoutes)("%s is 403 store_scope at a store the person does not work at", async (_id, route) => {
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93"] });
    const client = await staffClient(t, person.row.id, "zona-g");
    const res = await call(client, route);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("store_scope");
  });

  it("an admin may work at any active store, and nobody at a closed one", async () => {
    const admin = await makeStaff(t, { role: "admin" });
    const anywhere = await staffClient(t, admin.row.id, "calle-85");
    expect(letThrough(await anywhere.get("/counter/today"))).toBe(true);
    await t.db.updateTable("stores").set({ active: false }).where("id", "=", "usaquen").execute();
    const closed = await staffClient(t, admin.row.id, "usaquen");
    expect((await closed.get("/counter/today")).error?.code).toBe("store_scope");
  });

  it("losing the store assignment takes effect on the next request", async () => {
    const person = await makeStaff(t, { role: "cashier", storeIds: ["calle-93"] });
    const client = await staffClient(t, person.row.id, "calle-93");
    expect(letThrough(await client.get("/counter/today"))).toBe(true);
    await t.db.deleteFrom("staff_stores").where("staff_id", "=", person.row.id).execute();
    expect((await client.get("/counter/today")).error?.code).toBe("store_scope");
  });
});

describe("a staff member who has not set their own password yet", () => {
  it("can only see who they are; everything else says password_change_required", async () => {
    const person = await makeStaff(t, { role: "admin", mustChangePassword: true });
    const client = await staffClient(t, person.row.id, "calle-93");
    expect((await client.get("/staff/me")).error?.code).not.toBe("password_change_required");
    for (const [id, route] of staffRoutes) {
      if (route.beforePasswordChange) continue;
      const res = await call(client, route);
      expect(res.status, id).toBe(403);
      expect(res.error?.code, id).toBe("password_change_required");
    }
  });
});

describe("accounts that were switched off", () => {
  it("a deactivated staff member is signed out at once", async () => {
    const person = await makeStaff(t, { role: "admin" });
    const client = await staffClient(t, person.row.id, "calle-93");
    expect(letThrough(await client.get("/admin/flags"))).toBe(true);
    await t.db.updateTable("staff_users").set({ active: false }).where("id", "=", person.row.id).execute();
    expect((await client.get("/admin/flags")).status).toBe(401);
  });

  it("a suspended member is told so, and a deleted one is nobody", async () => {
    const suspended = await makeMember(t);
    const client = await memberClient(t, suspended.row.id);
    expect(letThrough(await client.get("/me"))).toBe(true);
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", suspended.row.id).execute();
    const res = await client.get("/me");
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: new Date() }).where("id", "=", suspended.row.id).execute();
    expect((await client.get("/me")).status).toBe(401);
  });
});
