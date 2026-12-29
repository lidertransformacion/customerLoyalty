import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { sql } from "kysely";

import {
  API_MODULES,
  API_PREFIX,
  API_VERSION,
  CSRF_HEADER,
  ROUTES,
  type ApiModule,
  type HealthLiveResponse,
  type HealthReadyResponse,
  type RouteId,
  type WhereResponse,
} from "@/src/contract/api";

import { createClaude, type ClaudePort } from "./ai/claude";
import { createAiService } from "./ai/service";
import type { Db } from "./db/client";
import { EXPECTED_SCHEMA_VERSION } from "./db/migrate";
import type { Env } from "./env";
import { knownActor } from "./http/auth";
import { moduleRoutes, routeIdsOf } from "./http/route";
import type { AppContext } from "./http/context";
import { createCounterTokens } from "./lib/countertoken";
import { checkCsrf } from "./lib/csrf";
import { ApiError, apiError, toApiError } from "./lib/errors";
import { createFlagStore } from "./lib/flags";
import { rateLimitKey } from "./lib/ip";
import type { PasswordHasher } from "./lib/password";
import { IpRateLimiter } from "./lib/ratelimit";
import { systemClock, type Clock } from "./lib/time";
import adminModule from "./modules/admin";
import authModule from "./modules/auth";
import bookingsModule from "./modules/bookings";
import campaignsModule from "./modules/campaigns";
import coreModule from "./modules/core";
import counterModule from "./modules/counter";
import eventsModule from "./modules/events";
import feedbackModule from "./modules/feedback";
import identityModule from "./modules/identity";
import insightsModule from "./modules/insights";
import meModule from "./modules/me";
import ordersModule from "./modules/orders";
import passesModule from "./modules/passes";
import pushModule from "./modules/push";
import staffModule from "./modules/staff";
import tiersModule from "./modules/tiers";
import walletModule from "./modules/wallet";
import { createIdentityProvider } from "./identity";
import type { IdentityProvider } from "./identity/types";
import { createPaymentProvider } from "./payments";
import type { PaymentProvider } from "./payments/types";
import { createPassService, type PassSenders } from "./passes";
import { createOtpProvider, createTurnstile, type OtpProvider, type TurnstileVerifier } from "./otp";
import { createPushProvider, createPushService, type PushProvider } from "./push";

/**
 * The application: one Fastify instance that serves the API under `/api` and, when `web/dist`
 * exists, the built PWA on the same origin (so the session is a first-party HttpOnly cookie and
 * there is no CORS at all).
 *
 * This file is the shared spine. The modules under `modules/` are mounted here once and add
 * their routes through `http/route.ts`; none of them needs to touch this file.
 */

/**
 * Partial so a module of the contract can be written after its routes: a missing one is registered
 * as stubs below (501 `not_implemented`), so the API boots and the authorisation matrix covers it.
 * Every module of schema 15 exists.
 */
const MODULES: Partial<Record<ApiModule, (app: FastifyInstance) => Promise<void>>> = {
  core: coreModule as (app: FastifyInstance) => Promise<void>,
  auth: authModule as (app: FastifyInstance) => Promise<void>,
  me: meModule as (app: FastifyInstance) => Promise<void>,
  counter: counterModule as (app: FastifyInstance) => Promise<void>,
  staff: staffModule as (app: FastifyInstance) => Promise<void>,
  admin: adminModule as (app: FastifyInstance) => Promise<void>,
  campaigns: campaignsModule as (app: FastifyInstance) => Promise<void>,
  events: eventsModule as (app: FastifyInstance) => Promise<void>,
  orders: ordersModule as (app: FastifyInstance) => Promise<void>,
  feedback: feedbackModule as (app: FastifyInstance) => Promise<void>,
  insights: insightsModule as (app: FastifyInstance) => Promise<void>,
  tiers: tiersModule as (app: FastifyInstance) => Promise<void>,
  wallet: walletModule as (app: FastifyInstance) => Promise<void>,
  passes: passesModule as (app: FastifyInstance) => Promise<void>,
  identity: identityModule as (app: FastifyInstance) => Promise<void>,
  push: pushModule as (app: FastifyInstance) => Promise<void>,
  bookings: bookingsModule as (app: FastifyInstance) => Promise<void>,
};

/** The ALB keeps idle connections for 60 s; Node must outlive it or the ALB reuses a closed socket (sporadic 502). */
export const KEEP_ALIVE_TIMEOUT_MS = 65_000;
export const HEADERS_TIMEOUT_MS = 66_000;

/** Largest JSON body accepted. The biggest honest request is a batch of 50 events. */
const BODY_LIMIT_BYTES = 64 * 1024;

export type AppDeps = {
  env: Env;
  db: Db;
  hasher: PasswordHasher;
  clock?: Clock;
  /** Where the JSON log lines go. Default: stdout. Tests pass a stream to read them back. */
  logStream?: { write: (line: string) => void };
  /**
   * FOR TESTS ONLY: adds routes of the test's own before the app is sealed, so a test can prove
   * something about the pipeline (the 501 envelope, a 204) without depending on which contract
   * routes happen to be written yet. The server never passes it.
   */
  extend?: (app: FastifyInstance) => void | Promise<void>;
  /**
   * The Anthropic client of the AI layer. Left out: built from `ANTHROPIC_API_KEY` when there is
   * one, else none (rules only). Tests pass a fake, or `null`; no test ever reaches the network.
   */
  claude?: ClaudePort | null;
  /** FOR TESTS: the AI layer's backoff without waiting. */
  aiSleep?: (ms: number) => Promise<void>;
  /**
   * Schema 9: the wallet's payment provider. Left out: built from `PAYMENTS_PROVIDER` (none,
   * `sandbox` or `wompi`). Tests pass their own (a fake that signs its webhooks); none reaches a network.
   */
  payments?: PaymentProvider | null;
  /**
   * Schema 10: Apple's push and Google's Wallet API. Left out: the real ones when each wallet is
   * configured. Tests pass fakes; none reaches a network.
   */
  passSenders?: PassSenders;
  /**
   * Schema 11: the identity provider. Left out: built from `IDENTITY_PROVIDER` (none, `sandbox` or
   * `didit`). Tests pass their own (a fake that signs its webhooks); none reaches a network.
   */
  identity?: IdentityProvider | null;
  /**
   * Schema 15: the push provider. Left out: built from `PUSH_PROVIDER` (none, `log` or `expo`).
   * Tests pass a fake that records what would have been sent; none reaches a network.
   */
  push?: PushProvider | null;
  /** FOR TESTS: the pause before a push is tried again. */
  pushSleep?: (ms: number) => Promise<void>;
  /**
   * 29-Dec: the sender of sign-in codes (Twilio Verify). Left out: built from `LOGIN_CODE_PROVIDER`
   * (none, `log` or `twilio`). Tests pass a fake that records what would have been sent and
   * approves the code it chooses; none reaches a network.
   */
  otp?: OtpProvider | null;
  /** 29-Dec: the human check before a code. Left out: built from `TURNSTILE_*` (none without the keys). Tests pass a fake. */
  turnstile?: TurnstileVerifier | null;
};

/** The providers' servers: no Origin, no cookie, proved by their signature over the raw body. */
const PROVIDER_WEBHOOKS: ReadonlySet<RouteId> = new Set<RouteId>(["wallet.webhook", "identity.webhook"]);

/** Apple Wallet's own calls (its pass web service): no Origin, no cookie, proved by the pass's token. */
const APPLE_WEB_SERVICE: ReadonlySet<RouteId> = new Set<RouteId>([
  "passes.appleRegister",
  "passes.appleUnregister",
  "passes.appleSerials",
  "passes.appleLatest",
  "passes.appleLog",
]);

/** Only what is safe to print about an error: never the driver's `detail`, which quotes row values. */
type SafeError = { type: string; message: string; stack: string; [key: string]: unknown };

export function safeError(error: unknown): SafeError {
  if (typeof error !== "object" || error === null) return { type: "Error", message: String(error), stack: "" };
  const source = error as Record<string, unknown>;
  const cause = source.cause;
  const type = typeof source.name === "string" ? source.name : "Error";
  let message = typeof source.message === "string" ? source.message : "";
  let stack = typeof source.stack === "string" ? source.stack : "";
  const sqlState = typeof source.code === "string" && /^[0-9A-Z]{5}$/.test(source.code) ? source.code : null;
  // Class 22 (data exception) quotes the offending value after a colon:
  // `invalid input syntax for type uuid: "1032456789"`. Keep the sentence, drop the value, and
  // drop it from the first line of the stack too, which repeats the message.
  if (sqlState?.startsWith("22")) {
    const colon = message.indexOf(":");
    if (colon >= 0) message = message.slice(0, colon);
    stack = [`${type}: ${message}`, ...stack.split("\n").filter((line) => /^\s+at /.test(line))].join("\n");
  }
  return {
    type,
    message,
    stack,
    // `pgCode` / `errno`, never `code`: a key called `code` is redacted (reset codes are called that)
    ...(sqlState ? { pgCode: sqlState } : typeof source.code === "string" ? { errno: source.code } : {}),
    ...(typeof source.constraint === "string" ? { constraint: source.constraint } : {}),
    ...(typeof source.table === "string" ? { table: source.table } : {}),
    ...(cause !== undefined && cause !== error ? { cause: safeError(cause) } : {}),
  };
}

function pathOf(url: string): string {
  const index = url.indexOf("?");
  return index < 0 ? url : url.slice(0, index);
}

/**
 * Is this path under the API? Judged on the decoded, lower-cased path: `/API/v1/x` and
 * `/api%2Fv1/x` match no route, and must get the JSON 404 (and the limiter and the CSRF check),
 * not the app shell.
 */
export function isApiPath(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // malformed escapes: judge the raw text
  }
  path = path.toLowerCase();
  return path === "/api" || path.startsWith("/api/");
}

/** What a request the HTTP parser itself refused gets back: the contract envelope, written by hand on the socket. */
function rawBadRequest(): string {
  const body = JSON.stringify(apiError("bad_request").toBody());
  return [
    "HTTP/1.1 400 Bad Request",
    "content-type: application/json; charset=utf-8",
    `content-length: ${Buffer.byteLength(body)}`,
    "cache-control: no-store",
    "connection: close",
    "",
    body,
  ].join("\r\n");
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { env } = deps;
  const clock = deps.clock ?? systemClock;

  const app = Fastify({
    // One proxy hop (the ALB): `request.ip` is the client, not the balancer, and a client cannot
    // forge it by sending its own X-Forwarded-For. Written as a function because the typings do
    // not take the number form; the meaning is the same ("trust the first N hops").
    trustProxy: env.trustProxy === 0 ? false : (_address: string, hop: number) => hop < env.trustProxy,
    bodyLimit: BODY_LIMIT_BYTES,
    keepAliveTimeout: KEEP_ALIVE_TIMEOUT_MS,
    // A request that never became a request (a broken request line, headers too large): Fastify's
    // default answers in its own shape; ours is the contract envelope.
    clientErrorHandler: (error, socket) => {
      if ((error as NodeJS.ErrnoException).code === "ECONNRESET" || !socket.writable) {
        socket.destroy();
        return;
      }
      socket.end(rawBadRequest());
    },
    // ids are ours: a client-sent id could forge log lines
    genReqId: () => randomUUID(),
    // the one request line is written below, with the route pattern and without the query string
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: "requestId" }),
    logger: {
      level: env.logLevel,
      base: { service: "loyalty-api" },
      messageKey: "msg",
      // Belt and braces. Nothing below logs a body, a header or a cookie on purpose; if a future
      // line passes an object that has one of these keys, it is blanked.
      redact: {
        censor: "[redacted]",
        paths: [
          "req.headers",
          "headers",
          "body",
          "cookie",
          "cookies",
          "authorization",
          "password",
          "*.password",
          "newPassword",
          "*.newPassword",
          "currentPassword",
          "*.currentPassword",
          "cedula",
          "*.cedula",
          "token",
          "*.token",
          "memberRef",
          "*.memberRef",
          "code",
          "*.code",
          "setupCode",
          "*.setupCode",
        ],
      },
      serializers: { err: safeError },
      ...(deps.logStream ? { stream: deps.logStream } : {}),
    },
  });
  app.server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  app.server.headersTimeout = HEADERS_TIMEOUT_MS;

  const flags = createFlagStore(deps.db, { clock });
  const claude = deps.claude !== undefined ? deps.claude : env.anthropicApiKey ? createClaude(env.anthropicApiKey) : null;
  const ctx: AppContext = {
    env,
    db: deps.db,
    flags,
    hasher: deps.hasher,
    tokens: createCounterTokens(env.counterTokenKey),
    ipLimiter: new IpRateLimiter(),
    clock,
    ai: createAiService({
      db: deps.db,
      flags,
      claude,
      budgetUsd: env.aiMonthlyBudgetUsd,
      jobs: env.aiJobs,
      clock,
      log: {
        info: (object, message) => app.log.info(object, message),
        warn: (object, message) => app.log.warn(object, message),
        error: (object, message) => app.log.error(object, message),
      },
      ...(deps.aiSleep ? { sleep: deps.aiSleep } : {}),
    }),
    payments: deps.payments !== undefined ? deps.payments : createPaymentProvider(env),
    passes: createPassService(
      env,
      deps.db,
      { info: (object, message) => app.log.info(object, message), warn: (object, message) => app.log.warn(object, message) },
      deps.passSenders,
    ),
    identity: deps.identity !== undefined ? deps.identity : createIdentityProvider(env),
    push: createPushService({
      db: deps.db,
      flags,
      provider: deps.push !== undefined ? deps.push : createPushProvider(env, { info: (object, message) => app.log.info(object, message) }),
      clock,
      log: { info: (object, message) => app.log.info(object, message), warn: (object, message) => app.log.warn(object, message) },
      ...(deps.pushSleep ? { sleep: deps.pushSleep } : {}),
    }),
    otp: deps.otp !== undefined ? deps.otp : createOtpProvider(env, { info: (object, message) => app.log.info(object, message) }, clock),
    turnstile: deps.turnstile !== undefined ? deps.turnstile : createTurnstile(env),
  };
  app.decorate("ctx", ctx);
  // the background work of the AI layer stops with the app
  app.addHook("onClose", async () => {
    await ctx.ai.stop();
    await ctx.passes.updater.stop();
    await ctx.push.idle();
  });
  app.decorate("contractRoutes", new Map<RouteId, { implemented: boolean }>());

  // JSON only. A form or a text body is not a way into this API.
  app.removeContentTypeParser("text/plain");

  // Most fetch wrappers send `Content-Type: application/json` on every request, also on a POST or
  // DELETE with no body (logout, cancel a redemption). Fastify's own parser calls that empty body
  // an error; here it is simply no body. Anything else goes through Fastify's parser unchanged,
  // which keeps its refusal of `__proto__` and `constructor` keys.
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    // a payment provider signs the bytes it sent: the webhook keeps them as they came
    const bodyRoute = request.routeOptions.config?.routeId;
    if (bodyRoute && PROVIDER_WEBHOOKS.has(bodyRoute) && typeof body === "string") request.rawBody = body;
    if (typeof body === "string" && body.trim() === "") {
      done(null, undefined);
      return;
    }
    parseJson(request, body as string, done);
  });

  /* ---------- every request ---------- */

  app.addHook("onRequest", async (request, reply) => {
    const pathname = pathOf(request.url);
    reply.header("x-request-id", request.id);
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    reply.header("content-security-policy", "frame-ancestors 'none'");
    reply.header("permissions-policy", "camera=(self), geolocation=(self), microphone=(), payment=()");
    if (env.cookieSecure) reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");

    if (!isApiPath(pathname)) return;
    reply.header("cache-control", "no-store");

    // the probes must answer even under a flood, and must never be throttled
    if (pathname.startsWith("/api/health/")) return;

    ctx.ipLimiter.check("api", rateLimitKey(request.ip), clock().getTime());

    // A payment or identity provider's server sends no Origin and no cookie: its notice is proved by
    // its own signature, checked by the handler against the raw body. Nothing there reads a session.
    const routeId = request.routeOptions.config?.routeId;
    if (routeId && PROVIDER_WEBHOOKS.has(routeId)) return;
    // Apple Wallet on a device: no Origin and no cookie either; the pass's own token is checked by the handler
    if (routeId && APPLE_WEB_SERVICE.has(routeId)) return;

    const header = request.headers[CSRF_HEADER];
    const verdict = checkCsrf(
      {
        method: request.method,
        origin: request.headers.origin,
        secFetchSite: typeof request.headers["sec-fetch-site"] === "string" ? request.headers["sec-fetch-site"] : undefined,
        csrfHeader: typeof header === "string" ? header : undefined,
      },
      env.allowedOrigins,
    );
    if (!verdict.ok) throw apiError("csrf_failed", { message: `The request did not come from the app (${verdict.reason}).` });
  });

  app.addHook("onResponse", async (request, reply) => {
    const pathname = pathOf(request.url);
    if (pathname.startsWith("/api/health/")) return;
    request.log.info(
      {
        method: request.method,
        // The pattern (`/api/v1/admin/members/:id`), never the path as it was typed: the contract
        // keeps personal values out of URLs, but a log line must not depend on every client
        // obeying it. An unmatched request logs `route: null`.
        route: request.routeOptions.url ?? null,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
        ...knownActor(request),
      },
      "request",
    );
  });

  /* ---------- errors: one shape, whatever went wrong ---------- */

  const fromFastify = (error: FastifyError): ApiError | null => {
    const code = typeof error.code === "string" ? error.code : "";
    if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") return apiError("unsupported_media_type");
    if (code === "FST_ERR_CTP_BODY_TOO_LARGE" || error.statusCode === 413) return apiError("payload_too_large");
    if (code.startsWith("FST_ERR_CTP_") || code === "FST_ERR_VALIDATION" || error instanceof SyntaxError) return apiError("bad_request");
    if (error.statusCode === 404) return apiError("not_found");
    if (typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) return apiError("bad_request");
    return null;
  };

  const sendError = (request: FastifyRequest, reply: FastifyReply, error: ApiError): FastifyReply => {
    if (error.retryAfter !== undefined) reply.header("retry-after", String(error.retryAfter));
    reply.header("cache-control", "no-store");
    return reply.code(error.status).type("application/json; charset=utf-8").send(error.toBody(request.id));
  };

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const known = error instanceof ApiError ? error : (fromFastify(error) ?? toApiError(error));
    if (known.status >= 500 && known.code !== "not_implemented" && known.code !== "maintenance") {
      request.log.error({ err: known.cause ?? error, errorCode: known.code }, "request failed");
    } else {
      // `errorCode`, not `code`: a key called `code` is redacted, because reset codes are called that
      request.log.info({ errorCode: known.code, status: known.status }, "request refused");
    }
    return sendError(request, reply, known);
  });

  /* ---------- unversioned: health and the city hint ---------- */

  // Touches nothing. If this fails the process is gone and the task is replaced.
  app.get("/api/health/live", async (): Promise<HealthLiveResponse> => ({ status: "ok" }));

  // One round trip to the database, and the schema this build was written against.
  app.get("/api/health/ready", async (): Promise<HealthReadyResponse> => {
    let schemaVersion: number;
    try {
      const result = await sql<{ version: number | null }>`SELECT max(version)::int AS version FROM schema_migrations`.execute(ctx.db);
      schemaVersion = result.rows[0]?.version ?? 0;
    } catch (error) {
      throw apiError("unavailable", { message: "The database is not reachable.", retryAfter: 5, cause: error });
    }
    if (schemaVersion < EXPECTED_SCHEMA_VERSION) {
      throw apiError("unavailable", {
        message: `The database is at migration ${schemaVersion}; this build needs ${EXPECTED_SCHEMA_VERSION}. Run the migrations.`,
        retryAfter: 5,
      });
    }
    return { status: "ok", database: "ok", schemaVersion, apiVersion: API_VERSION, release: env.releaseId };
  });

  // Cloudflare resolved the visitor's city at the edge; on AWS nothing does, so the app falls
  // back to its default city. Same shape as web/functions/api/where.ts.
  app.get("/api/where", async (): Promise<WhereResponse> => ({
    city: null,
    region: null,
    country: "CO",
    lat: null,
    lng: null,
    timezone: null,
    source: "api",
  }));

  /* ---------- /api/v1: the modules ---------- */

  for (const name of API_MODULES) {
    const plugin = MODULES[name];
    if (plugin) await app.register(plugin, { prefix: API_PREFIX });
    else {
      await app.register(
        async (scope) => {
          const routes = moduleRoutes(scope, name);
          for (const id of routeIdsOf(name)) routes.stub(id as never);
        },
        { prefix: API_PREFIX },
      );
    }
  }

  if (deps.extend) await deps.extend(app);

  /* ---------- the PWA, when it has been built ---------- */

  const indexFile = path.join(env.webDistDir, "index.html");
  const servesWeb = existsSync(indexFile);
  if (servesWeb) {
    await app.register(fastifyStatic, {
      root: env.webDistDir,
      index: ["index.html"],
      // nothing in web/dist starts with a dot; if something ever does, it is not for the public
      dotfiles: "ignore",
      // leftovers of the Cloudflare Pages build (`_redirects`, `_headers`): configuration, not content
      allowedPath: (pathName) => !/^\/_[a-z]+$/i.test(pathName),
      // hashed files never change; everything else (index.html, sw.js, the manifest) is revalidated
      // on every load, or a phone would keep an old shell after a deploy
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        const immutable = filePath.includes(`${path.sep}assets${path.sep}`);
        reply.header("cache-control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const pathname = pathOf(request.url);
    const isRead = request.method === "GET" || request.method === "HEAD";
    // A client-side route (`/home`, `/barra`) is the app shell. A missing file with an extension
    // (`/assets/old-chunk.js`) is a real 404, or a stale tab would get HTML where it wants JS.
    const looksLikeFile = /\.[a-z0-9]{1,8}$/i.test(pathname);
    if (servesWeb && isRead && !isApiPath(pathname) && !looksLikeFile) {
      reply.header("cache-control", "no-cache");
      return reply.type("text/html; charset=utf-8").sendFile("index.html");
    }
    return sendError(request, reply, apiError("not_found"));
  });

  /* ---------- the contract is the checklist ---------- */

  await app.ready();
  const missing = (Object.keys(ROUTES) as RouteId[]).filter((id) => !app.contractRoutes.has(id));
  if (missing.length > 0) {
    throw new Error(`Routes of the contract with no handler or stub: ${missing.join(", ")}`);
  }

  return app;
}
