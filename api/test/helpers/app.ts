import type { FastifyInstance } from "fastify";

import { API_PREFIX, CSRF_HEADER, CSRF_HEADER_VALUE, IDEMPOTENCY_HEADER } from "@/src/contract/api";
import type { ApiErrorBody } from "@/src/contract/errors";

import type { ClaudePort } from "../../src/ai/claude";
import { buildApp } from "../../src/app";
import type { Env } from "../../src/env";
import type { AppContext } from "../../src/http/context";
import type { IdentityProvider } from "../../src/identity/types";
import type { PaymentProvider } from "../../src/payments/types";
import type { PassSenders } from "../../src/passes";
import type { OtpProvider, TurnstileVerifier } from "../../src/otp";
import type { PushProvider } from "../../src/push";
import { createPasswordHasher, type PasswordHasher } from "../../src/lib/password";
import { sessionCookieName, type SessionKind } from "../../src/lib/session";
import { createTestDatabase, type TestDatabase } from "./db";
import { TEST_ORIGIN, testEnv } from "./env";

/**
 * The app as a test drives it: a real Fastify instance over a real, private database, called
 * with `inject` (no socket). One per test file:
 *
 *   let t: TestApp;
 *   beforeAll(async () => { t = await createTestApp(); });
 *   afterAll(() => t.close());
 *
 *   const browser = t.client();                       // keeps cookies, like a browser tab
 *   const res = await browser.post("/auth/code", { phone: "3001234567", country: "CO" });
 *   expect(res.status).toBe(200);
 */

export type TestClock = {
  now: () => Date;
  /** Moves the app's clock forward (or back) relative to real time. */
  advance: (ms: number) => void;
  reset: () => void;
};

export type TestResponse<T = unknown> = {
  status: number;
  /** Parsed JSON, or null when the body is empty or not JSON. */
  body: T;
  /** The contract error, when the status is not 2xx. */
  error: ApiErrorBody["error"] | null;
  headers: Record<string, string | string[] | number | undefined>;
  text: string;
};

export type RequestOptions = {
  headers?: Record<string, string>;
  /** Client address as the load balancer would report it (X-Forwarded-For). */
  ip?: string;
  /** Sends the request without the Origin and CSRF headers, as a foreign page would. */
  bare?: boolean;
  /** Adds an Idempotency-Key header. `true` makes a fresh one. */
  idempotencyKey?: string | true;
  query?: Record<string, string>;
};

export type TestClient = {
  get: <T = unknown>(path: string, options?: RequestOptions) => Promise<TestResponse<T>>;
  post: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => Promise<TestResponse<T>>;
  put: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => Promise<TestResponse<T>>;
  patch: <T = unknown>(path: string, body?: unknown, options?: RequestOptions) => Promise<TestResponse<T>>;
  delete: <T = unknown>(path: string, options?: RequestOptions) => Promise<TestResponse<T>>;
  /** The cookies this client holds, by name. */
  cookies: Map<string, string>;
  /** Puts a session cookie in the jar, as if the client had signed in. */
  setSession: (kind: SessionKind, token: string) => void;
  clearCookies: () => void;
};

export type TestApp = {
  app: FastifyInstance;
  ctx: AppContext;
  env: Env;
  database: TestDatabase;
  db: TestDatabase["db"];
  hasher: PasswordHasher;
  clock: TestClock;
  /** Every JSON log line the app wrote, parsed. */
  logs: Record<string, unknown>[];
  /** The raw log output, to search for things that must never be there. */
  logText: () => string;
  /** A new client with its own cookie jar. Paths are relative to `/api/v1` unless they start with `/api`. */
  client: () => TestClient;
  close: () => Promise<void>;
};

export type TestAppOptions = {
  /** Environment overrides, as they would appear in the process environment. */
  env?: Record<string, string | undefined>;
  /** Reuse a database another helper made (for tests that build two apps over one database). */
  database?: TestDatabase;
  /** Routes of the test's own, added before the app is sealed (see `AppDeps.extend`). */
  extend?: (app: FastifyInstance) => void | Promise<void>;
  /**
   * Schema 6: the Anthropic client of the AI layer. Default `null` (no key: rules only). A test of
   * the AI layer passes a fake (`test/helpers/claude.ts`); no test ever reaches the network.
   */
  claude?: ClaudePort | null;
  /**
   * Schema 9: the wallet's payment provider. Left out: from the environment (`PAYMENTS_PROVIDER`,
   * none in tests unless a test sets it). A test of the webhook passes a fake that signs its notices.
   */
  payments?: PaymentProvider | null;
  /**
   * Schema 10: Apple's push and Google's Wallet API. Default: none (nothing is sent, nothing reaches
   * a network). A test of the updates passes fakes that record what would have been sent.
   */
  passSenders?: PassSenders;
  /**
   * Schema 11: the identity provider. Left out: from the environment (`IDENTITY_PROVIDER`, none in
   * tests unless a test sets it). A test of the webhook passes a fake that signs its notices.
   */
  identity?: IdentityProvider | null;
  /**
   * Schema 15: the push provider. Default `null` (nothing is sent). A test of the pushes passes a
   * fake that records what would have been sent (`test/push/helpers.ts`); none reaches a network.
   */
  push?: PushProvider | null;
  /**
   * 29-Dec: the sender of sign-in codes (Twilio Verify). Default `null` (none: `POST /auth/code`
   * answers 503 and nobody gets in). A test of the door passes `fakeOtp()` (`test/helpers/otp.ts`),
   * which records what would have been sent and approves the code it chose; none reaches a network.
   */
  otp?: OtpProvider | null;
  /** 29-Dec: the human check before a code. Default `null` (off). */
  turnstile?: TurnstileVerifier | null;
};

let clientCounter = 0;

function fullPath(path: string): string {
  return path.startsWith("/api") || !path.startsWith("/") ? path : `${API_PREFIX}${path}`;
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const database = options.database ?? (await createTestDatabase());
  // the house's daily cap (50 in production, 29-Dec) would stop a test file that sends many codes: wide open unless a test narrows it
  const env = testEnv({ DATABASE_URL: database.serviceUrl, MIGRATION_DATABASE_URL: database.url, OTP_DAILY_LIMIT: "100000", ...options.env });
  const hasher = createPasswordHasher(env.passwordPepper);

  let offset = 0;
  const clock: TestClock = {
    now: () => new Date(Date.now() + offset),
    advance: (ms) => {
      offset += ms;
    },
    reset: () => {
      offset = 0;
    },
  };

  const lines: string[] = [];
  const app = await buildApp({
    env,
    db: database.db,
    hasher,
    clock: clock.now,
    logStream: { write: (line) => void lines.push(line) },
    ...(options.extend ? { extend: options.extend } : {}),
    claude: options.claude ?? null,
    ...(options.payments !== undefined ? { payments: options.payments } : {}),
    passSenders: options.passSenders ?? { apns: null, google: null },
    ...(options.identity !== undefined ? { identity: options.identity } : {}),
    push: options.push ?? null,
    otp: options.otp ?? null,
    turnstile: options.turnstile ?? null,
    // backoff without waiting
    aiSleep: async () => undefined,
    pushSleep: async () => undefined,
  });

  const client = (): TestClient => {
    const cookies = new Map<string, string>();
    // each client is its own address, as each phone is: one test's traffic never trips the
    // per-IP limiter for another. Pass `ip` to share or to choose an address.
    clientCounter += 1;
    // each browser on a network of its own (a /24 is what the server counts), so the per-network allowances of one test never spill into the next
    const ownIp = `10.${(clientCounter >> 8) & 255}.${clientCounter & 255}.7`;

    const send = async <T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body: unknown, opts: RequestOptions = {}): Promise<TestResponse<T>> => {
      const headers: Record<string, string> = {};
      if (!opts.bare) {
        headers.origin = TEST_ORIGIN;
        headers[CSRF_HEADER] = CSRF_HEADER_VALUE;
      }
      if (cookies.size > 0) headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
      headers["x-forwarded-for"] = opts.ip ?? ownIp;
      if (opts.idempotencyKey) headers[IDEMPOTENCY_HEADER] = opts.idempotencyKey === true ? crypto.randomUUID() : opts.idempotencyKey;
      Object.assign(headers, opts.headers);

      const response = await app.inject({
        method,
        url: fullPath(path),
        headers,
        ...(opts.query ? { query: opts.query } : {}),
        ...(body === undefined ? {} : { payload: body as object }),
      });

      const setCookie = response.headers["set-cookie"];
      for (const cookie of setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie]) {
        const [pair = ""] = cookie.split(";");
        const index = pair.indexOf("=");
        const name = pair.slice(0, index);
        const value = pair.slice(index + 1);
        if (value === "" || /max-age=0/i.test(cookie)) cookies.delete(name);
        else cookies.set(name, value);
      }

      let parsed: unknown = null;
      try {
        parsed = response.body ? JSON.parse(response.body) : null;
      } catch {
        parsed = null;
      }
      const error = parsed && typeof parsed === "object" && "error" in parsed ? (parsed as ApiErrorBody).error : null;
      return { status: response.statusCode, body: parsed as T, error, headers: response.headers, text: response.body };
    };

    return {
      get: (path, opts) => send("GET", path, undefined, opts),
      post: (path, body, opts) => send("POST", path, body, opts),
      put: (path, body, opts) => send("PUT", path, body, opts),
      patch: (path, body, opts) => send("PATCH", path, body, opts),
      delete: (path, opts) => send("DELETE", path, undefined, opts),
      cookies,
      setSession: (kind, token) => void cookies.set(sessionCookieName(kind, env.cookieSecure), token),
      clearCookies: () => cookies.clear(),
    };
  };

  return {
    app,
    ctx: app.ctx,
    env,
    database,
    db: database.db,
    hasher,
    clock,
    logs: new Proxy([] as Record<string, unknown>[], {
      get: (_target, property) => {
        const parsed = lines.flatMap((chunk) => chunk.split("\n")).filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
        return Reflect.get(parsed, property);
      },
    }),
    logText: () => lines.join(""),
    client,
    close: async () => {
      await app.close();
      if (!options.database) await database.drop();
    },
  };
}
