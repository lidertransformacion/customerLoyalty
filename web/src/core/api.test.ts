import { describe, expect, it } from "vitest";

import { ROUTES, type RouteId } from "@/src/contract/api";
import { ERROR_STATUS, type ErrorCode } from "@/src/contract/errors";
import { copy } from "@/src/i18n/strings";

import {
  buildPath,
  CLIENT_ERROR_CODES,
  createApi,
  errorText,
  errorTextKey,
  uuidFromBytes,
  weakPasswordTextKey,
  type ApiClock,
  type ApiFailureCode,
  type FailureEvent,
  type FetchInit,
  type ResponseLike,
} from "./api";
import { isOutdated } from "./client-version";

type Sent = { url: string; init: FetchInit };

function answer(status: number, body: unknown, headers: Record<string, string> = {}): ResponseLike {
  const lower: Record<string, string> = { "content-type": "application/json; charset=utf-8" };
  for (const [key, value] of Object.entries(headers)) lower[key.toLowerCase()] = value;
  return {
    status,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    text: async () => (typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body)),
  };
}

/** A clock that never fires by itself: the test fires the timers it wants. */
function fakeClock(now = Date.parse("2026-11-30T15:00:00.000Z")) {
  const timers = new Map<number, () => void>();
  let next = 1;
  const clock: ApiClock = {
    now: () => now,
    setTimeout: (run) => {
      const handle = next++;
      timers.set(handle, run);
      return handle;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  return {
    clock,
    pending: () => timers.size,
    fireAll: () => {
      for (const run of [...timers.values()]) run();
    },
  };
}

function harness(respond: (sent: Sent) => Promise<ResponseLike> | ResponseLike) {
  const sent: Sent[] = [];
  const time = fakeClock();
  let keys = 0;
  const api = createApi({
    fetch: async (url, init) => {
      const request = { url, init };
      sent.push(request);
      return respond(request);
    },
    clock: time.clock,
    newKey: () => `key-${++keys}`,
    clientVersion: 2971234,
  });
  const failures: FailureEvent[] = [];
  api.onFailure((event) => failures.push(event));
  return { api, sent, time, failures, last: () => sent[sent.length - 1]! };
}

const CONFIG = { apiVersion: 1 };

describe("buildPath", () => {
  it("puts every route under /api/v1", () => {
    expect(buildPath("config.get")).toBe("/api/v1/config");
    expect(buildPath("staff.me")).toBe("/api/v1/staff/me");
  });

  it("fills the parameters of the path, encoded", () => {
    expect(buildPath("counter.reversePurchase", { id: "9b2f" })).toBe("/api/v1/counter/purchases/9b2f/reverse");
    expect(buildPath("me.setConsent", { purpose: "marketing_whatsapp" })).toBe("/api/v1/me/consents/marketing_whatsapp");
    expect(buildPath("admin.updateStore", { id: "calle 93/b" })).toBe("/api/v1/admin/stores/calle%2093%2Fb");
  });

  it("appends the query and leaves out what is empty", () => {
    expect(buildPath("me.home", undefined, { since: "120" })).toBe("/api/v1/me/home?since=120");
    expect(buildPath("admin.listPurchases", undefined, { storeId: "zona-g", limit: 20, cursor: undefined, status: "" })).toBe(
      "/api/v1/admin/purchases?storeId=zona-g&limit=20",
    );
    expect(buildPath("admin.listAudit", undefined, { from: "2026-11-30T05:00:00.000Z" })).toBe(
      "/api/v1/admin/audit?from=2026-11-30T05%3A00%3A00.000Z",
    );
    expect(buildPath("counter.today", undefined, {})).toBe("/api/v1/counter/today");
  });

  it("refuses a path with a parameter missing", () => {
    expect(buildPath("admin.getMember")).toBeNull();
    expect(buildPath("admin.getMember", { id: "" })).toBeNull();
  });

  it("knows a path for every route of the contract", () => {
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      // `provider` (schema 9, the payment webhook), the device ids of Apple Wallet and the hero image Google fetches (schema 10) are server-to-server routes, built here for completeness
      const path = buildPath(id, { id: "x", key: "redeem", purpose: "personalisation", provider: "wompi", deviceId: "d1", passTypeId: "pass-x", serial: "s1", version: "abc123", name: "cafe-3.png" });
      expect(path, id).toMatch(/^\/api\/v1\/[a-z0-9/._-]+$/);
    }
  });
});

describe("call: what is sent", () => {
  it("a GET carries the session, the version and nothing that changes state", async () => {
    const { api, last } = harness(() => answer(200, CONFIG));
    const result = await api.call("config.get");

    expect(result).toEqual({ ok: true, data: CONFIG });
    expect(last().url).toBe("/api/v1/config");
    expect(last().init.method).toBe("GET");
    expect(last().init.credentials).toBe("same-origin");
    expect(last().init.cache).toBe("no-store");
    expect(last().init.body).toBeUndefined();
    expect(last().init.headers).toEqual({ accept: "application/json", "x-client-version": "2971234" });
  });

  it("a POST with a body carries the CSRF header and JSON", async () => {
    const { api, last } = harness(() => answer(200, { staff: { id: "s1" } }));
    await api.call("staff.login", { body: { username: "cajero", password: "una-clave-larga" } });

    expect(last().init.method).toBe("POST");
    expect(last().init.headers).toEqual({
      accept: "application/json",
      "x-client-version": "2971234",
      "x-lbt-csrf": "1",
      "content-type": "application/json",
    });
    expect(JSON.parse(last().init.body ?? "")).toEqual({ username: "cajero", password: "una-clave-larga" });
  });

  it("a POST without a body sends no content type and no body", async () => {
    const { api, last } = harness(() => answer(204, undefined));
    const result = await api.call("staff.logout");

    expect(result).toEqual({ ok: true, data: undefined });
    expect(last().init.headers["x-lbt-csrf"]).toBe("1");
    expect(last().init.headers["content-type"]).toBeUndefined();
    expect(last().init.body).toBeUndefined();
  });

  it("PUT, PATCH and DELETE carry the CSRF header too", async () => {
    const { api, sent } = harness(() => answer(200, {}));
    await api.call("staff.setStore", { body: { storeId: "zona-g" } });
    await api.call("me.update", { body: { name: "Ana" } });
    await api.call("me.removeContact", { params: { id: "c1" } });

    expect(sent.map((request) => request.init.method)).toEqual(["PUT", "PATCH", "DELETE"]);
    for (const request of sent) expect(request.init.headers["x-lbt-csrf"]).toBe("1");
    expect(sent[2]!.url).toBe("/api/v1/me/contacts/c1");
    expect(sent[2]!.init.headers["content-type"]).toBeUndefined();
  });

  it("sends the idempotency key it was given, and makes new ones on request", async () => {
    const { api, last } = harness(() => answer(201, { purchase: {} }));
    const key = api.newKey();
    await api.call("counter.registerPurchase", {
      body: { memberRef: "ref", receiptRef: "367250330118", amountCop: 50000 },
      idempotencyKey: key,
    });

    expect(key).toBe("key-1");
    expect(api.newKey()).toBe("key-2");
    expect(last().init.headers["idempotency-key"]).toBe("key-1");
  });

  it("sends params and query together", async () => {
    const { api, last } = harness(() => answer(200, { items: [], nextCursor: null }));
    await api.call("admin.listPurchases", { query: { storeId: "calle-93", limit: 50 } });
    expect(last().url).toBe("/api/v1/admin/purchases?storeId=calle-93&limit=50");
  });

  it("does not send a request whose path cannot be built", async () => {
    const { api, sent } = harness(() => answer(200, {}));
    const result = await api.call("admin.getMember", { params: { id: "" } });
    expect(result).toMatchObject({ ok: false, error: { code: "bad_request", status: 0 } });
    expect(sent).toHaveLength(0);
  });

  it("clears its timer when the answer arrives", async () => {
    const { api, time } = harness(() => answer(200, CONFIG));
    await api.call("config.get");
    expect(time.pending()).toBe(0);
  });
});

describe("call: what comes back", () => {
  it("a 204 is a success without data, whatever the body", async () => {
    const { api } = harness(() => answer(204, "ignored"));
    expect(await api.call("auth.logout")).toEqual({ ok: true, data: undefined });
  });

  it("reads the error envelope: code, status, fields, details and the request id", async () => {
    const { api, failures } = harness(() =>
      answer(422, {
        error: {
          code: "weak_password",
          message: "Password refused.",
          fields: { password: "too_short", ignored: 3 },
          details: { minClientVersion: 4 },
          requestId: "req-1",
        },
      }),
    );
    const result = await api.call("staff.password", { body: { currentPassword: "a", newPassword: "b" } });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "weak_password",
        status: 422,
        fields: { password: "too_short" },
        retryAfter: null,
        details: { minClientVersion: 4 },
        requestId: "req-1",
      },
    });
    expect(failures).toEqual([{ route: "staff.password", error: (result as { error: unknown }).error }]);
  });

  it("takes retry-after from the body", async () => {
    const { api } = harness(() => answer(429, { error: { code: "rate_limited", message: "Slow down.", retryAfter: 37 } }, { "Retry-After": "40" }));
    const result = await api.call("staff.login", { body: { username: "a", password: "b" } });
    expect(result).toMatchObject({ ok: false, error: { code: "rate_limited", status: 429, retryAfter: 37 } });
  });

  it("takes retry-after from the header when the body has none, in seconds or as a date", async () => {
    const seconds = harness(() => answer(503, { error: { code: "unavailable", message: "Busy." } }, { "Retry-After": "5" }));
    expect(await seconds.api.call("config.get")).toMatchObject({ ok: false, error: { code: "unavailable", retryAfter: 5 } });

    const dated = harness(() => answer(503, { error: { code: "maintenance", message: "Back soon." } }, { "Retry-After": "Mon, 30 Nov 2026 15:01:30 GMT" }));
    expect(await dated.api.call("config.get")).toMatchObject({ ok: false, error: { code: "maintenance", retryAfter: 90 } });
  });

  it("falls back on the request id of the header", async () => {
    const { api } = harness(() => answer(401, { error: { code: "unauthenticated", message: "Sign in first." } }, { "X-Request-Id": "req-9" }));
    expect(await api.call("staff.me")).toMatchObject({ ok: false, error: { code: "unauthenticated", status: 401, requestId: "req-9" } });
  });

  it("a code this build does not know is `unknown`, with the status kept", async () => {
    const { api } = harness(() => answer(409, { error: { code: "something_new", message: "?" } }));
    expect(await api.call("me.get")).toMatchObject({ ok: false, error: { code: "unknown", status: 409 } });
  });

  it("no network is `network`, not an exception", async () => {
    const { api, failures } = harness(() => {
      throw new TypeError("Failed to fetch");
    });
    const result = await api.call("me.get");
    expect(result).toEqual({ ok: false, error: { code: "network", status: 0, fields: {}, retryAfter: null, details: {}, requestId: null } });
    expect(failures).toHaveLength(1);
  });

  it("HTML where JSON was expected is `bad_response`, on a 200 and on an error", async () => {
    const shell = harness(() => answer(200, "<!doctype html><html><body><div id=\"root\"></div></body></html>", { "content-type": "text/html" }));
    expect(await shell.api.call("config.get")).toMatchObject({ ok: false, error: { code: "bad_response", status: 200 } });

    const gateway = harness(() => answer(502, "<html><body><h1>502 Bad Gateway</h1></body></html>", { "content-type": "text/html" }));
    expect(await gateway.api.call("me.get")).toMatchObject({ ok: false, error: { code: "bad_response", status: 502 } });

    const empty = harness(() => answer(200, ""));
    expect(await empty.api.call("me.get")).toMatchObject({ ok: false, error: { code: "bad_response", status: 200 } });

    const notAnEnvelope = harness(() => answer(500, { message: "boom" }));
    expect(await notAnEnvelope.api.call("me.get")).toMatchObject({ ok: false, error: { code: "bad_response", status: 500 } });
  });

  it("a body that cannot be read is `network`", async () => {
    const { api } = harness(() => ({
      status: 200,
      headers: { get: () => null },
      text: async () => {
        throw new Error("connection reset");
      },
    }));
    expect(await api.call("me.get")).toMatchObject({ ok: false, error: { code: "network" } });
  });

  it("no answer within the limit is `timeout`, and the request is cancelled", async () => {
    const { api, time, last } = harness(
      ({ init }) =>
        new Promise<ResponseLike>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const pending = api.call("me.get");
    await Promise.resolve();
    expect(time.pending()).toBe(1);
    time.fireAll();

    expect(await pending).toMatchObject({ ok: false, error: { code: "timeout", status: 0 } });
    expect(last().init.signal.aborted).toBe(true);
  });

  it("a call the screen cancels is `aborted`, and nobody is told", async () => {
    const { api, failures } = harness(
      ({ init }) =>
        new Promise<ResponseLike>((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const controller = new AbortController();
    const pending = api.call("me.get", { signal: controller.signal });
    await Promise.resolve();
    controller.abort();

    expect(await pending).toMatchObject({ ok: false, error: { code: "aborted" } });
    expect(failures).toHaveLength(0);

    const already = new AbortController();
    already.abort();
    expect(await api.call("me.get", { signal: already.signal })).toMatchObject({ ok: false, error: { code: "aborted" } });
  });

  it("a listener can stop listening, and one that throws changes nothing", async () => {
    const { api } = harness(() => answer(401, { error: { code: "unauthenticated", message: "Sign in first." } }));
    const heard: string[] = [];
    const stop = api.onFailure(({ route }) => heard.push(route));
    api.onFailure(() => {
      throw new Error("listener bug");
    });

    expect(await api.call("staff.me")).toMatchObject({ ok: false, error: { code: "unauthenticated" } });
    stop();
    await api.call("me.get");
    expect(heard).toEqual(["staff.me"]);
  });
});

describe("uuidFromBytes", () => {
  it("writes a version 4 UUID", () => {
    expect(uuidFromBytes(new Uint8Array(16))).toBe("00000000-0000-4000-8000-000000000000");
    expect(uuidFromBytes(new Uint8Array(16).fill(255))).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });
});

describe("error copy", () => {
  const codes = [...(Object.keys(ERROR_STATUS) as ErrorCode[]), ...CLIENT_ERROR_CODES] as ApiFailureCode[];

  it("has a sentence for every code of the contract and every code of its own", () => {
    for (const code of codes) {
      const text = copy.errors[errorTextKey(code)];
      expect(typeof text, code).toBe("string");
      expect(text.length, code).toBeGreaterThan(10);
    }
  });

  it("says the same thing for an unknown account and a wrong password", () => {
    expect(errorTextKey("invalid_credentials")).toBe("invalidCredentials");
    expect(copy.errors.invalidCredentials).not.toMatch(/no existe/i);
  });

  it("says why a password was refused", () => {
    expect(weakPasswordTextKey("too_short")).toBe("tooShort");
    expect(weakPasswordTextKey("contains_cedula")).toBe("containsCedula");
    expect(weakPasswordTextKey("something_else")).toBeNull();

    const refused = (reason: string) => errorText(copy.errors, { code: "weak_password", fields: { password: reason }, retryAfter: null });
    expect(refused("too_short")).toBe("Muy corta: usa al menos 8 caracteres.");
    expect(refused("too_long")).toBe("Muy larga: usa menos de 128 caracteres.");
    expect(refused("common")).toBe(copy.errors.password.common);
    expect(refused("contains_cedula")).toBe(copy.errors.password.containsCedula);
    expect(refused("something_else")).toBe(copy.errors.weakPassword);
  });

  it("says how long to wait when the server said so, without a countdown", () => {
    const wait = (retryAfter: number | null) => errorText(copy.errors, { code: "rate_limited", fields: {}, retryAfter });
    expect(wait(null)).toBe(copy.errors.rateLimited);
    expect(wait(20)).toMatch(/un minuto/);
    expect(wait(600)).toMatch(/unos 10 minutos/);
  });

  it("answers the rest with the sentence of the code", () => {
    expect(errorText(copy.errors, { code: "network", fields: {}, retryAfter: null })).toBe(copy.errors.network);
    expect(errorText(copy.errors, { code: "maintenance", fields: {}, retryAfter: 60 })).toBe(copy.errors.maintenance);
  });
});

describe("isOutdated", () => {
  it("is true only for a numbered build below the minimum", () => {
    expect(isOutdated(100, 101)).toBe(true);
    expect(isOutdated(100, 100)).toBe(false);
    expect(isOutdated(100, 0)).toBe(false);
    expect(isOutdated(0, 500)).toBe(false);
    expect(isOutdated(100, Number.NaN)).toBe(false);
  });
});

/** Never run: the compiler is the test. Each `@ts-expect-error` is a call the contract forbids. */
export async function typesOfTheContract(api: ReturnType<typeof createApi>) {
  await api.call("config.get");
  await api.call("me.home", { query: { since: "12" } });
  const home = await api.call("me.home");
  if (home.ok) home.data.member.cerezas satisfies number;

  // @ts-expect-error a route with a body cannot be called without it
  await api.call("staff.login");
  // @ts-expect-error the body is the one of the contract
  await api.call("staff.login", { body: { user: "a", password: "b" } });
  // @ts-expect-error a route with a parameter cannot be called without it
  await api.call("admin.getMember");
  // @ts-expect-error a route marked idempotent needs its key
  await api.call("me.createRedemption", { body: { rewardId: "cappuccino" } });
  // @ts-expect-error a route that is not idempotent takes no key
  await api.call("staff.logout", { idempotencyKey: "k" });
  // @ts-expect-error a route without a body takes none
  await api.call("staff.me", { body: {} });
  // @ts-expect-error the route must exist
  await api.call("staff.unknown");
}
