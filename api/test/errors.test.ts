import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, CSRF_HEADER, ROUTES, type RouteDef, type RouteId } from "@/src/contract/api";
import { ERROR_STATUS, isErrorCode } from "@/src/contract/errors";

import { apiError } from "../src/lib/errors";
import { createTestApp, type TestApp } from "./helpers/app";
import { TEST_ORIGIN } from "./helpers/env";
import { expectPastTheDoor } from "./helpers/expect";
import { makeMember, memberClient } from "./helpers/factories";

let t: TestApp;

beforeAll(async () => {
  // Routes of this file's own, so nothing here depends on which contract routes are written yet.
  t = await createTestApp({
    extend: (app) => {
      app.post("/api/v1/__test/unwritten", async () => {
        throw apiError("not_implemented");
      });
      app.post("/api/v1/__test/echo", async (request) => ({ body: request.body === undefined ? "none" : request.body }));
    },
  });
});

afterAll(() => t.close());

/** Sends bytes exactly as given, which the JSON-minded client helper cannot do. */
function raw(method: string, path: string, payload: string | Buffer, headers: Record<string, string> = {}) {
  return t.app.inject({
    method: method as "POST",
    url: `${API_PREFIX}${path}`,
    payload,
    headers: { origin: TEST_ORIGIN, [CSRF_HEADER]: "1", ...headers },
  });
}

function expectEnvelope(body: string, code: string) {
  const parsed = JSON.parse(body) as { error: Record<string, unknown> };
  expect(Object.keys(parsed)).toEqual(["error"]);
  expect(parsed.error.code).toBe(code);
  expect(typeof parsed.error.message).toBe("string");
  expect(parsed.error.requestId).toMatch(/^[0-9a-f-]{36}$/);
  for (const key of Object.keys(parsed.error)) {
    expect(["code", "message", "fields", "details", "retryAfter", "requestId"]).toContain(key);
  }
  return parsed.error;
}

describe("the error envelope", () => {
  it("an unknown API path is 404 not_found as JSON, never the app shell", async () => {
    for (const path of ["/api/v1/nope", "/api/v2/config", "/api", "/api/v1/auth/code/login/extra"]) {
      const res = await t.app.inject({ method: "GET", url: path });
      expect(res.statusCode, path).toBe(404);
      expect(res.headers["content-type"]).toContain("application/json");
      expectEnvelope(res.body, "not_found");
    }
  });

  it("a known path with the wrong method is 404 too", async () => {
    const res = await t.client().delete("/config");
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe("not_found");
  });

  it("a route that is not written yet is 501 not_implemented, in the envelope", async () => {
    const res = await t.client().post("/__test/unwritten", {});
    expect(res.status).toBe(501);
    expectEnvelope(res.text, "not_implemented");
  });

  it("a contract route that is still a stub answers 501 once the caller is past the door", async () => {
    // whichever public POST is still a stub today; when none is left this has nothing to say
    const stub = (Object.keys(ROUTES) as RouteId[]).find((id) => {
      const route = ROUTES[id] as RouteDef;
      return route.access === "public" && route.method === "POST" && !route.flag && t.app.contractRoutes.get(id)?.implemented === false;
    });
    if (!stub) return;
    const res = await t.client().post(ROUTES[stub].path, {});
    expect(res.status, stub).toBe(501);
    expectEnvelope(res.text, "not_implemented");
  });

  it("malformed JSON is 400 bad_request", async () => {
    const res = await raw("POST", "/auth/code/login", '{"phone": "3001234567", "code": ', { "content-type": "application/json" });
    expect(res.statusCode).toBe(400);
    expectEnvelope(res.body, "bad_request");
    expect(res.body).not.toContain("3001234567");
  });

  it("an empty body declared as JSON is simply no body: most fetch wrappers send the header on every request", async () => {
    for (const payload of ["", "  \n"]) {
      const res = await raw("POST", "/__test/echo", payload, { "content-type": "application/json" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ body: "none" });
    }
    // the bodyless routes of the contract, called the way the web client will call them
    const logout = await raw("POST", "/auth/logout", "", { "content-type": "application/json" });
    expectPastTheDoor(logout);
    expect(logout.statusCode).not.toBe(400);
    const member = await memberClient(t, (await makeMember(t)).row.id);
    const cancel = await member.delete("/me/redemptions/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e", { headers: { "content-type": "application/json" } });
    expect(cancel.error?.code).not.toBe("bad_request");
  });

  it("a real JSON body still goes through the strict parser", async () => {
    const fine = await raw("POST", "/__test/echo", '{"a":1}', { "content-type": "application/json; charset=utf-8" });
    expect(fine.json()).toEqual({ body: { a: 1 } });
    const poisoned = await raw("POST", "/__test/echo", '{"constructor": {"prototype": {"admin": true}}}', { "content-type": "application/json" });
    expect(poisoned.statusCode).toBe(400);
    expectEnvelope(poisoned.body, "bad_request");
  });

  it("anything but JSON is 415 unsupported_media_type: no forms, no plain text", async () => {
    for (const type of ["application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=x", "application/xml"]) {
      const res = await raw("POST", "/auth/code/login", "phone=3001234567&code=123456", { "content-type": type });
      expect(res.statusCode, type).toBe(415);
      expectEnvelope(res.body, "unsupported_media_type");
    }
  });

  it("a body over the limit is 413 payload_too_large", async () => {
    const res = await raw("POST", "/auth/code/login", JSON.stringify({ padding: "x".repeat(70 * 1024) }), { "content-type": "application/json" });
    expect(res.statusCode).toBe(413);
    expectEnvelope(res.body, "payload_too_large");
  });

  it("an attempt at prototype poisoning is refused as a bad request", async () => {
    const res = await raw("POST", "/auth/code/login", '{"__proto__": {"admin": true}}', { "content-type": "application/json" });
    expect(res.statusCode).toBe(400);
    expectEnvelope(res.body, "bad_request");
  });

  it("a missing or malformed Idempotency-Key is a validation error on the routes that need one", async () => {
    const member = await makeMember(t, { verificationLevel: 1 });
    const client = await memberClient(t, member.row.id);
    const missing = await client.post("/me/redemptions", { rewardId: "invite" });
    expect(missing.status).toBe(400);
    expect(missing.error).toMatchObject({ code: "validation_failed", fields: { "idempotency-key": "required" } });
    const malformed = await client.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: "abc" });
    expect(malformed.error).toMatchObject({ code: "validation_failed", fields: { "idempotency-key": "invalid" } });
    const fine = await client.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expectPastTheDoor(fine);
    expect(fine.error?.fields?.["idempotency-key"]).toBeUndefined();
  });

  it("every answer under /api says no-store and names its request", async () => {
    const res = await t.client().get("/config");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    const refused = await t.client().get("/me");
    expect(refused.headers["cache-control"]).toBe("no-store");
    expect(refused.error?.requestId).toBe(refused.headers["x-request-id"]);
  });

  it("ignores a request id sent by the client: ids in the logs are ours", async () => {
    const res = await t.client().get("/config", { headers: { "x-request-id": "forged\n{\"level\":60}" } });
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("carries the security headers on every answer", async () => {
    const res = await t.client().get("/config");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
    expect(res.headers["permissions-policy"]).toContain("camera=(self)");
    // plain http in tests: no HSTS, and the cookie is not Secure
    expect(res.headers["strict-transport-security"]).toBeUndefined();
  });

  it("over https it adds HSTS", async () => {
    const secure = await createTestApp({ database: t.database, env: { PUBLIC_ORIGIN: "https://brujula.example.test" } });
    const res = await secure.app.inject({ method: "GET", url: "/api/v1/config" });
    expect(res.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    await secure.app.close();
  });
});

describe("the contract and the app agree", () => {
  it("every route of the contract is mounted under /api/v1, once", () => {
    const ids = Object.keys(ROUTES) as RouteId[];
    expect(t.app.contractRoutes.size).toBe(ids.length);
    for (const id of ids) {
      const route = ROUTES[id];
      expect(t.app.hasRoute({ method: route.method, url: `${API_PREFIX}${route.path}` }), id).toBe(true);
    }
  });

  it("every error code maps to a real HTTP error status", () => {
    for (const [code, status] of Object.entries(ERROR_STATUS)) {
      expect(isErrorCode(code)).toBe(true);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
  });

  it("lists what is still a stub, so nobody ships one by accident", () => {
    const stubs = [...t.app.contractRoutes].filter(([, state]) => !state.implemented).map(([id]) => id);
    const done = [...t.app.contractRoutes].filter(([, state]) => state.implemented).map(([id]) => id);
    expect(done).toContain("config.get");
    expect(stubs.length + done.length).toBe(Object.keys(ROUTES).length);
  });
});
