import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, CSRF_HEADER } from "@/src/contract/api";

import { createTestApp, type TestApp } from "./helpers/app";
import { TEST_ORIGIN } from "./helpers/env";
import { expectPastTheDoor } from "./helpers/expect";
import { makeMember, memberClient } from "./helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ env: { ALLOWED_ORIGINS: "http://127.0.0.1:5173" } });
});

afterAll(() => t.close());

function post(headers: Record<string, string>, path = "/auth/logout") {
  return t.app.inject({ method: "POST", url: `${API_PREFIX}${path}`, headers });
}

const good = { origin: TEST_ORIGIN, [CSRF_HEADER]: "1" };

describe("CSRF on state-changing requests", () => {
  it("a same-origin request with the custom header reaches the route", async () => {
    const res = await post(good);
    expectPastTheDoor(res);
    expect(res.statusCode).not.toBe(403);
  });

  it("no Origin: refused", async () => {
    const res = await post({ [CSRF_HEADER]: "1" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("csrf_failed");
  });

  it("another site's Origin: refused, even with the header and a valid session cookie", async () => {
    const member = await makeMember(t);
    const client = await memberClient(t, member.row.id);
    const res = await client.post("/me/password", { currentPassword: "a", newPassword: "b" }, { headers: { origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("csrf_failed");
  });

  it("no custom header: refused (this is what a cross-site form looks like)", async () => {
    const res = await post({ origin: TEST_ORIGIN });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("csrf_failed");
    const wrong = await post({ origin: TEST_ORIGIN, [CSRF_HEADER]: "yes" });
    expect(wrong.statusCode).toBe(403);
  });

  it("Sec-Fetch-Site present and not same-origin: refused", async () => {
    for (const site of ["cross-site", "same-site", "none"]) {
      const res = await post({ ...good, "sec-fetch-site": site });
      expect(res.statusCode, site).toBe(403);
    }
  });

  it("Sec-Fetch-Site missing (iOS before 16.4) or same-origin: accepted", async () => {
    expectPastTheDoor(await post(good));
    expectPastTheDoor(await post({ ...good, "sec-fetch-site": "same-origin" }));
  });

  it("every origin of the allow list works, and nothing else", async () => {
    expectPastTheDoor(await post({ ...good, origin: "http://127.0.0.1:5173" }));
    for (const origin of ["http://localhost:5174", "https://localhost:5173", "http://localhost:5173.evil.example", "null"]) {
      expect((await post({ ...good, origin })).statusCode, origin).toBe(403);
    }
  });

  it("covers PUT, PATCH and DELETE as well as POST", async () => {
    for (const [method, path] of [["PUT", "/me/consents/personalisation"], ["PATCH", "/me"], ["DELETE", "/me/contacts/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e"]] as const) {
      const res = await t.app.inject({ method, url: `${API_PREFIX}${path}` });
      expect(res.statusCode, method).toBe(403);
      expect(res.json().error.code).toBe("csrf_failed");
    }
  });

  it("does not get in the way of reads", async () => {
    const res = await t.app.inject({ method: "GET", url: `${API_PREFIX}/config`, headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } });
    expect(res.statusCode).toBe(200);
  });

  it("is checked before the session, the body or the route's own logic", async () => {
    // an unknown route and a broken body still answer csrf_failed first
    const unknown = await t.app.inject({ method: "POST", url: `${API_PREFIX}/does/not/exist` });
    expect(unknown.statusCode).toBe(403);
    const broken = await t.app.inject({ method: "POST", url: `${API_PREFIX}/auth/code/login`, payload: "{not json", headers: { "content-type": "application/json" } });
    expect(broken.statusCode).toBe(403);
  });

  it("never answers with CORS headers: there is no cross-origin access to open", async () => {
    const preflight = await t.app.inject({
      method: "OPTIONS",
      url: `${API_PREFIX}/auth/code/login`,
      headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": CSRF_HEADER },
    });
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
    expect(preflight.headers["access-control-allow-headers"]).toBeUndefined();
    const res = await post(good);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
