import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_VERSION, type ConfigResponse, type HealthReadyResponse, type WhereResponse } from "@/src/contract/api";
import { FLAG_DEFAULTS } from "@/src/contract/flags";
import { RULE_VERSION } from "@/src/data/rules";

import { HEADERS_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS } from "../src/app";
import { EXPECTED_SCHEMA_VERSION } from "../src/db/migrate";
import { createTestApp, type TestApp } from "./helpers/app";
import { createTestDatabase } from "./helpers/db";
import { makePilotStore, makePolicy, setFlag } from "./helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

describe("health", () => {
  it("live answers without touching anything", async () => {
    const res = await t.client().get("/api/health/live", { bare: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("ready makes a database round trip and reports the schema", async () => {
    const res = await t.client().get<HealthReadyResponse>("/api/health/ready", { bare: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "ok", schemaVersion: EXPECTED_SCHEMA_VERSION, apiVersion: API_VERSION, release: null });
  });

  it("ready is 503 unavailable when the database is gone, and live still answers", async () => {
    const doomed = await createTestDatabase();
    const app = await createTestApp({ database: doomed });
    expect((await app.client().get("/api/health/ready")).status).toBe(200);
    // the database disappears under a running app
    await doomed.drop();
    const ready = await app.client().get("/api/health/ready");
    expect(ready.status).toBe(503);
    expect(ready.error).toMatchObject({ code: "unavailable", retryAfter: 5 });
    expect(ready.headers["retry-after"]).toBe("5");
    // the reason stays in the logs; the answer says nothing about the database
    expect(ready.text).not.toMatch(/pool|postgres|ECONN|password/i);
    const live = await app.client().get("/api/health/live");
    expect(live.status).toBe(200);
    // and an ordinary request gets the envelope, not a stack trace
    const config = await app.client().get("/config");
    expect(config.status).toBeGreaterThanOrEqual(500);
    expect(["internal", "unavailable"]).toContain(config.error?.code);
    expect(config.text).not.toMatch(/pool|postgres|ECONN|password|loyalty_test/i);
    await app.app.close();
  });

  it("ready is 503 when the migrations have not run", async () => {
    const empty = await createTestDatabase({ migrated: false });
    const app = await createTestApp({ database: empty });
    const ready = await app.client().get("/api/health/ready");
    expect(ready.status).toBe(503);
    expect(ready.error?.code).toBe("unavailable");
    await app.app.close();
    await empty.drop();
  });

  it("is never rate limited and never logged", async () => {
    const client = t.client();
    for (let index = 0; index < 700; index += 1) await client.get("/api/health/live", { ip: "198.51.100.200" });
    const res = await client.get("/api/health/live", { ip: "198.51.100.200" });
    expect(res.status).toBe(200);
    expect(t.logText()).not.toContain("/api/health/live");
  });

  it("outlives the load balancer's idle connections", () => {
    expect(KEEP_ALIVE_TIMEOUT_MS).toBe(65_000);
    expect(HEADERS_TIMEOUT_MS).toBe(66_000);
    expect(t.app.server.keepAliveTimeout).toBe(65_000);
    expect(t.app.server.headersTimeout).toBe(66_000);
  });
});

describe("GET /api/where", () => {
  it("has the shape of the Cloudflare function it replaces, with no city", async () => {
    const res = await t.client().get<WhereResponse>("/api/where");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ city: null, region: null, country: "CO", lat: null, lng: null, timezone: null, source: "api" });
  });
});

describe("GET /api/v1/config", () => {
  it("is public and carries flags, stores, versions and no policy before one is published", async () => {
    const res = await t.client().get<ConfigResponse>("/config", { bare: true });
    expect(res.status).toBe(200);
    expect(res.body.apiVersion).toBe(API_VERSION);
    expect(res.body.ruleVersion).toBe(RULE_VERSION);
    expect(res.body.minClientVersion).toBe(0);
    expect(res.body.flags).toEqual(FLAG_DEFAULTS);
    expect(res.body.maintenance).toBe(false);
    expect(res.body.policy).toBeNull();
    expect(res.body.signup).toEqual({ open: true, inviteRequired: true });
    expect(res.body.stores.map((store) => store.id)).toEqual([
      "zona-g", "calle-93", "calle-85", "usaquen", "calle-109", "calle-122", "specialized", "adidas", "calle-79", "calle-140", "salitre",
      "ciudad-del-rio", "laureles", "manila", "provenza",
    ]);
    // Cartagena is listed but closed until it launches
    expect(res.body.stores.some((store) => store.id === "getsemani")).toBe(false);
    expect(res.body.stores[1]).toEqual({ id: "calle-93", name: "Calle 93", city: "Bogotá", pilot: false });
    expect(Math.abs(new Date(res.body.serverTime).getTime() - Date.now())).toBeLessThan(5000);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("shows the policy in force, the pilot stores, and hides closed stores", async () => {
    await makePolicy(t, "2026-11-30");
    await t.db
      .insertInto("policies")
      .values({ version: "2027-01-15", data_policy_url: "https://example.test/p2", terms_url: "https://example.test/t2", effective_from: new Date(Date.now() + 86_400_000) })
      .execute();
    await makePilotStore(t, "calle-93");
    await t.db.updateTable("stores").set({ active: false }).where("id", "=", "usaquen").execute();
    await t.db.insertInto("stores").values({ id: "sura-calle-100", name: "Sura Calle 100", city: "Bogotá", pilot: true, sort_order: 5 }).execute();

    const res = await t.client().get<ConfigResponse>("/config");
    // the version dated tomorrow is not in force yet
    expect(res.body.policy).toMatchObject({ version: "2026-11-30", dataPolicyUrl: "https://example.test/politica-de-datos", termsUrl: "https://example.test/terminos" });
    expect(res.body.stores.map((store) => store.id).slice(0, 5)).toEqual(["sura-calle-100", "zona-g", "calle-93", "calle-85", "calle-109"]);
    expect(res.body.stores.some((store) => store.id === "usaquen")).toBe(false);
    expect(res.body.stores.filter((store) => store.pilot).map((store) => store.id)).toEqual(["sura-calle-100", "calle-93"]);
  });

  it("follows the switches", async () => {
    await setFlag(t, "invite_required", false);
    await setFlag(t, "wallet", true);
    await setFlag(t, "signup_open", false);
    const res = await t.client().get<ConfigResponse>("/config");
    expect(res.body.flags.wallet).toBe(true);
    expect(res.body.signup).toEqual({ open: false, inviteRequired: false });
    await setFlag(t, "signup_open", true);
    await setFlag(t, "invite_required", true);
    await setFlag(t, "wallet", false);
  });

  it("carries the minimum client version from the environment", async () => {
    const app = await createTestApp({ database: t.database, env: { MIN_CLIENT_VERSION: "42" } });
    const res = await app.client().get<ConfigResponse>("/config", { headers: { "x-client-version": "7" } });
    // /config itself is never refused: it is how an old app learns it is old
    expect(res.status).toBe(200);
    expect(res.body.minClientVersion).toBe(42);
    const refused = await app.client().get("/me", { headers: { "x-client-version": "7" } });
    expect(refused.status).toBe(401);
    await app.app.close();
  });
});
