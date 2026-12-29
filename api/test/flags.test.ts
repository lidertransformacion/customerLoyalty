import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ROUTES, type RouteDef, type RouteId } from "@/src/contract/api";
import { FLAG_DEFAULTS, FLAG_KEYS } from "@/src/contract/flags";

import { withTransaction } from "../src/db/tx";
import { FLAG_CACHE_MS, createFlagStore } from "../src/lib/flags";
import { createTestApp, type TestApp } from "./helpers/app";
import { expectPastTheDoor } from "./helpers/expect";
import { makeMember, makePilotStore, makeStaff, memberClient, setFlag, staffClient } from "./helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  for (const key of FLAG_KEYS) await t.db.updateTable("feature_flags").set({ enabled: FLAG_DEFAULTS[key] }).where("key", "=", key).execute();
  t.ctx.flags.invalidate();
});

describe("the flag store", () => {
  it("reads the table, and a missing row reads as its Monday default", async () => {
    await t.db.deleteFrom("feature_flags").where("key", "in", ["redeem", "wallet"]).execute();
    const store = createFlagStore(t.db);
    const flags = await store.all();
    expect(flags).toEqual(FLAG_DEFAULTS);
    expect(await store.get("redeem")).toBe(true);
    expect(await store.get("wallet")).toBe(false);
    await t.db.insertInto("feature_flags").values([{ key: "redeem", enabled: true }, { key: "wallet", enabled: false }]).execute();
  });

  it("ignores a switch this build does not know", async () => {
    await t.db.insertInto("feature_flags").values({ key: "from_the_future", enabled: true }).execute();
    const flags = await createFlagStore(t.db).all();
    expect(Object.keys(flags).sort()).toEqual([...FLAG_KEYS].sort());
    await t.db.deleteFrom("feature_flags").where("key", "=", "from_the_future").execute();
  });

  it("caches for a few seconds: a change made behind its back shows up after the cache time", async () => {
    let now = 1_000_000;
    const store = createFlagStore(t.db, { clock: () => new Date(now) });
    expect(await store.get("wallet")).toBe(false);
    await t.db.updateTable("feature_flags").set({ enabled: true }).where("key", "=", "wallet").execute();
    now += FLAG_CACHE_MS - 1;
    expect(await store.get("wallet")).toBe(false);
    now += 2;
    expect(await store.get("wallet")).toBe(true);
    expect(FLAG_CACHE_MS).toBeLessThanOrEqual(15_000);
  });

  it("a switch thrown through the store is seen at once, and says who threw it", async () => {
    const admin = await makeStaff(t, { role: "admin" });
    expect(await t.ctx.flags.get("campaigns")).toBe(false);
    await t.ctx.flags.set("campaigns", true, admin.row.id);
    expect(await t.ctx.flags.get("campaigns")).toBe(true);
    const row = await t.db.selectFrom("feature_flags").selectAll().where("key", "=", "campaigns").executeTakeFirstOrThrow();
    expect(row).toMatchObject({ enabled: true, updated_by: admin.row.id });
  });

  it("assertOn throws 403 feature_off naming the flag", async () => {
    await expect(t.ctx.flags.assertOn("wallet")).rejects.toMatchObject({ code: "feature_off", status: 403, details: { flag: "wallet" } });
    await expect(t.ctx.flags.assertOn("redeem")).resolves.toBeUndefined();
  });

  it("serves the last known answer when the database cannot be read, and one query serves a burst", async () => {
    let fail = false;
    let queries = 0;
    const flaky = new Proxy(t.db, {
      get(target, property, receiver) {
        if (property === "selectFrom") {
          return (...args: unknown[]) => {
            queries += 1;
            if (fail) throw new Error("connection refused");
            return (target.selectFrom as (...inner: unknown[]) => unknown)(...args);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    let now = 0;
    const store = createFlagStore(flaky, { clock: () => new Date(now) });
    await Promise.all(Array.from({ length: 25 }, () => store.all()));
    expect(queries).toBe(1);
    fail = true;
    now += FLAG_CACHE_MS + 1;
    expect(await store.get("redeem")).toBe(true);
    // with nothing cached, the failure is not papered over
    await expect(createFlagStore(flaky).all()).rejects.toThrow("connection refused");
  });
});

describe("a switch thrown inside a transaction", () => {
  it("is written with the caller's transaction and rolls back with it", async () => {
    const admin = await makeStaff(t, { role: "admin" });
    const at = new Date("2026-11-30T15:00:00.000Z");
    await expect(
      withTransaction(t.db, async (trx) => {
        const row = await t.ctx.flags.write(trx, "wallet", true, admin.row.id, at);
        expect(row).toMatchObject({ key: "wallet", enabled: true, updated_by: admin.row.id });
        throw new Error("the audit row could not be written");
      }),
    ).rejects.toThrow("audit row");
    t.ctx.flags.invalidate();
    expect(await t.ctx.flags.get("wallet")).toBe(false);

    const row = await withTransaction(t.db, (trx) => t.ctx.flags.write(trx, "wallet", true, admin.row.id, at));
    expect(row.updated_at.toISOString()).toBe(at.toISOString());
    // not seen until the caller says the transaction is in
    expect(await t.ctx.flags.get("wallet")).toBe(false);
    t.ctx.flags.invalidate();
    expect(await t.ctx.flags.get("wallet")).toBe(true);
  });

  it("a load that was already on its way cannot put the old value back in the cache", async () => {
    // a database whose first read answers late, with what the table held BEFORE the switch
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const slowFirstRead = new Proxy(t.db, {
      get(target, property, receiver) {
        if (property !== "selectFrom") return Reflect.get(target, property, receiver);
        return (...args: unknown[]) => {
          reads += 1;
          const query = (target.selectFrom as (...inner: unknown[]) => { select: (columns: unknown) => { execute: () => Promise<unknown> } })(...args);
          if (reads > 1) return query;
          return {
            select: (columns: unknown) => ({
              execute: async () => {
                const before = await query.select(columns).execute();
                await held;
                return before;
              },
            }),
          };
        };
      },
    });
    const store = createFlagStore(slowFirstRead);
    const early = store.get("wallet");
    // let the slow read take its snapshot, then throw the switch and tell the store
    await new Promise((resolve) => setTimeout(resolve, 50));
    await t.db.updateTable("feature_flags").set({ enabled: true }).where("key", "=", "wallet").execute();
    store.invalidate();
    // a request after the switch reads for itself and sees it
    expect(await store.get("wallet")).toBe(true);
    release?.();
    // the request that was waiting gets the old answer it asked for before the switch…
    expect(await early).toBe(false);
    // …and that answer never becomes the cache
    expect(await store.get("wallet")).toBe(true);
    expect(reads).toBe(2);
  });
});

describe("a route behind a flag", () => {
  it("answers 403 feature_off, naming the flag, while it is off", async () => {
    const member = await makeMember(t, { verificationLevel: 1 });
    const client = await memberClient(t, member.row.id);
    const off = await client.put("/me/taste-answers", { answers: [] });
    expect(off.status).toBe(403);
    expect(off.error).toMatchObject({ code: "feature_off", details: { flag: "taste_questions" } });
    await setFlag(t, "taste_questions", true);
    expectPastTheDoor(await client.put("/me/taste-answers", { answers: [] }));
  });

  it("each kill switch of the pilot closes its route", async () => {
    const member = await memberClient(t, (await makeMember(t, { verificationLevel: 1 })).row.id);
    const cashier = await staffClient(t, (await makeStaff(t, { role: "cashier" })).row.id);
    // `payments` is off on Monday (FLAG_DEFAULTS): the probe below starts with every switch on
    await setFlag(t, "payments", true);
    const cases: [RouteId, () => Promise<{ status: number; error: { code: string } | null }>][] = [
      ["auth.signup", () => t.client().post("/auth/signup", {})],
      ["me.createRedemption", () => member.post("/me/redemptions", {}, { idempotencyKey: true })],
      ["counter.registerPurchase", () => cashier.post("/counter/purchases", {}, { idempotencyKey: true })],
      ["counter.consumeRedemption", () => cashier.post("/counter/redemptions/consume", {})],
      // schema 17 (`feedback`, off by default, is covered in test/feedback/products.test.ts)
      ["bookings.create", () => member.post("/me/bookings", {})],
      ["bookings.mine", () => member.get("/me/bookings")],
      // schema 18: paying an order from the phone (no such order: 404, which is past the door)
      ["orders.pay", () => member.post("/me/orders/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e/pay", {})],
      ["orders.payment", () => member.get("/me/orders/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e/payment")],
    ];
    for (const [id, send] of cases) {
      const flag = (ROUTES[id] as RouteDef).flag;
      expect(flag, id).toBeDefined();
      expectPastTheDoor(await send(), `${id} with ${flag} on`);
      await setFlag(t, flag!, false);
      const res = await send();
      expect(res.status, `${id} with ${flag} off`).toBe(403);
      expect(res.error?.code).toBe("feature_off");
      await setFlag(t, flag!, true);
    }
  });

  it("the door is checked before the flag: a stranger learns nothing about what is switched off", async () => {
    await setFlag(t, "redeem", false);
    const res = await t.client().post("/me/redemptions", {}, { idempotencyKey: true });
    expect(res.status).toBe(401);
  });
});

describe("maintenance", () => {
  it("every state-changing route answers 503 maintenance, except the few that must keep working", async () => {
    const member = await memberClient(t, (await makeMember(t, { verificationLevel: 1 })).row.id);
    const admin = await staffClient(t, (await makeStaff(t, { role: "admin" })).row.id);
    await setFlag(t, "taste_questions", true);
    await setFlag(t, "maintenance", true);

    const sample = "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e";
    for (const [id, route] of Object.entries(ROUTES) as [RouteId, RouteDef][]) {
      const client = route.access === "member" ? member : route.access === "staff" ? admin : t.client();
      const url = route.path.replace(":purpose", "personalisation").replace(":key", "wallet").replace(":id", sample);
      const options = route.idempotent ? { idempotencyKey: true as const } : {};
      const res =
        route.method === "GET"
          ? await client.get(url, options)
          : route.method === "DELETE"
            ? await client.delete(url, options)
            : await (route.method === "POST" ? client.post : route.method === "PUT" ? client.put : client.patch)(url, {}, options);
      const mustStop = route.method !== "GET" && !route.duringMaintenance;
      if (mustStop) {
        expect(res.status, id).toBe(503);
        expect(res.error, id).toMatchObject({ code: "maintenance", retryAfter: 60 });
        expect(res.headers["retry-after"]).toBe("60");
      } else {
        expect(res.error?.code, id).not.toBe("maintenance");
      }
    }
  });

  it("reads keep working, and /config tells the app to show the notice", async () => {
    await setFlag(t, "maintenance", true);
    const res = await t.client().get<{ maintenance: boolean; signup: { open: boolean } }>("/config");
    expect(res.status).toBe(200);
    expect(res.body.maintenance).toBe(true);
    expect(res.body.signup.open).toBe(false);
    expect((await t.client().get("/api/health/ready")).status).toBe(200);
  });

  it("an admin can still sign in and switch it off", () => {
    const stillOpen = (Object.entries(ROUTES) as [RouteId, RouteDef][]).filter(([, route]) => route.duringMaintenance).map(([id]) => id).sort();
    // schema 9: a payment provider's notice settles money that already moved, maintenance or not
    expect(stillOpen).toEqual(["admin.setFlag", "auth.logout", "staff.login", "staff.logout", "staff.password", "staff.setStore", "wallet.webhook"].concat(
      // schema 10: Apple Wallet's own calls about a device (the passes track)
      ["passes.appleLog", "passes.appleRegister", "passes.appleUnregister", "passes.hero"],
      // schema 11: an identity provider's notice settles a decision already taken
      ["identity.webhook"],
      // 0016: the sign-in by phone is a door; since 29-Dec the only one
      ["auth.codeRequest", "auth.codeLogin"],
    ).sort());
  });
});

describe("the client version gate", () => {
  it("an app older than the API accepts gets 426 client_outdated; a current one and a plain client pass", async () => {
    const strict = await createTestApp({ database: t.database, env: { MIN_CLIENT_VERSION: "12" } });
    const client = strict.client();
    const old = await client.post("/auth/code/login", {}, { headers: { "x-client-version": "11" } });
    expect(old.status).toBe(426);
    expect(old.error).toMatchObject({ code: "client_outdated", details: { minClientVersion: 12 } });
    expectPastTheDoor(await client.post("/auth/code/login", {}, { headers: { "x-client-version": "12" } }));
    expectPastTheDoor(await client.post("/auth/code/login", {}, { headers: { "x-client-version": "300" } }));
    // curl, the tests and the load balancer send no version
    expectPastTheDoor(await client.post("/auth/code/login", {}));
    // nonsense in the header is ignored, not trusted
    expectPastTheDoor(await client.post("/auth/code/login", {}, { headers: { "x-client-version": "-1 OR 1=1" } }));
    await strict.app.close();
  });
});
