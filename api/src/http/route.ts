import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";

import {
  CLIENT_VERSION_HEADER,
  IDEMPOTENCY_HEADER,
  ROUTES,
  type ApiModule,
  type BodyOf,
  type ParamsOf,
  type QueryOf,
  type ResponseOf,
  type RouteDef,
  type RouteId,
} from "@/src/contract/api";

import { isStateChanging } from "../lib/csrf";
import { apiError } from "../lib/errors";
import { rateLimitKey } from "../lib/ip";
import { parseWith } from "../lib/validate";
import { commitSessionCookies, refreshSessionCookies, requireMember, requireStaff, requireStore, type AuthedMember, type AuthedStaff } from "./auth";
import type { AppContext } from "./context";

/**
 * How a module adds a route. The contract (`ROUTES` in `src/contract/api.ts`) already says the
 * method, the path, who may call it, which flag gates it and the success status; a module only
 * supplies the validation schemas and the handler:
 *
 *   const routes = moduleRoutes(app, "counter");
 *   routes.handle("counter.today", { query: todayQuery }, async ({ staff, storeId, query, ctx, now }) => {
 *     …
 *     return response;                      // typed as ResponseOf<"counter.today">
 *   });
 *   routes.stub("counter.resolve");         // 501 not_implemented until someone writes it
 *
 * Before the handler runs, in this order: the per-IP limiter (for the routes that hash),
 * the session and role check, the store check, the client-version gate, maintenance, the feature
 * flag, the idempotency key, and validation of params, query and body. A stub runs the same
 * checks, so the authorisation of a route is testable before its logic exists.
 */

/**
 * Routes that verify or create a password, or ask for or carry a sign-in code: limited per IP
 * before anything is parsed or hashed. A signed-in route belongs here too when it guesses at a
 * code: a stolen session must not get 600 guesses a minute. `test/ratelimit.test.ts` fails when a
 * route whose request carries a password or a code is missing.
 */
export const AUTH_LIMITED: ReadonlySet<RouteId> = new Set<RouteId>([
  "auth.signup",
  // 29-Dec: the code routes cost money (a text each) or guess at a code; the same bucket as a password
  "auth.codeRequest",
  "auth.codeLogin",
  "me.phoneCodeRequest",
  "me.reauthCodeRequest",
  "me.reauth",
  "staff.login",
  "staff.password",
]);

type Def<K extends RouteId> = (typeof ROUTES)[K];

type MemberPart<K extends RouteId> = Def<K>["access"] extends "member" ? { member: AuthedMember } : unknown;
type StaffPart<K extends RouteId> = Def<K>["access"] extends "staff" ? { staff: AuthedStaff } : unknown;
type StorePart<K extends RouteId> = Def<K> extends { store: true } ? { storeId: string } : unknown;
type IdempotencyPart<K extends RouteId> = Def<K> extends { idempotent: true } ? { idempotencyKey: string } : unknown;

export type HandlerInput<K extends RouteId> = {
  params: ParamsOf<K>;
  query: QueryOf<K>;
  body: BodyOf<K>;
  ctx: AppContext;
  /** The instant of this request, from `ctx.clock`. Use it instead of `new Date()`. */
  now: Date;
  request: FastifyRequest;
  /** For cookies and headers only; the status and the body come from the return value. */
  reply: FastifyReply;
} & MemberPart<K> &
  StaffPart<K> &
  StorePart<K> &
  IdempotencyPart<K>;

/** A route with no answer body (204) is written as a plain `async () => { … }`: `void`, not `undefined`. */
export type HandlerResult<K extends RouteId> = ResponseOf<K> extends undefined ? void : ResponseOf<K>;

export type Handler<K extends RouteId> = (input: HandlerInput<K>) => Promise<HandlerResult<K>>;

type SchemaFor<T> = z.ZodType<T>;

/** A schema is mandatory for every part the contract gives the route, and forbidden for the rest. */
export type Schemas<K extends RouteId> = (ParamsOf<K> extends undefined ? { params?: never } : { params: SchemaFor<ParamsOf<K>> }) &
  (QueryOf<K> extends undefined ? { query?: never } : { query: SchemaFor<QueryOf<K>> }) &
  (BodyOf<K> extends undefined ? { body?: never } : { body: SchemaFor<BodyOf<K>> });

type LooseSchemas = { params?: z.ZodType<unknown>; query?: z.ZodType<unknown>; body?: z.ZodType<unknown> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function register(
  app: FastifyInstance,
  moduleName: ApiModule,
  id: RouteId,
  schemas: LooseSchemas,
  handler: ((input: never) => Promise<unknown>) | null,
): void {
  const def: RouteDef = ROUTES[id];
  if (def.module !== moduleName) {
    throw new Error(`Route ${id} belongs to module "${def.module}", not "${moduleName}"`);
  }
  if (app.contractRoutes.has(id)) throw new Error(`Route ${id} is registered twice`);
  app.contractRoutes.set(id, { implemented: handler !== null });

  app.route({
    method: def.method,
    url: def.path,
    config: { routeId: id },

    // Before the body is read: a flood of sign-ins is turned away for the price of a map lookup.
    onRequest: async (request) => {
      if (AUTH_LIMITED.has(id)) app.ctx.ipLimiter.check("auth", rateLimitKey(request.ip), app.ctx.clock().getTime());
    },

    handler: async (request, reply) => {
      const ctx = app.ctx;
      const input: Record<string, unknown> = { ctx, request, reply, now: ctx.clock() };

      if (def.access === "member") {
        input.member = await requireMember(request);
      } else if (def.access === "staff") {
        const staff = await requireStaff(request, def.roles ?? [], { beforePasswordChange: def.beforePasswordChange === true });
        input.staff = staff;
        if (def.store) input.storeId = await requireStore(request, staff);
        // The own-account blocks compare cedulas: a cashier or lead with none on file could credit
        // and redeem for themselves unseen (30-Nov review, S4). The admin sets it from the panel.
        if (def.module === "counter" && (staff.role === "cashier" || staff.role === "store_lead") && !staff.cedulaHmac) {
          throw apiError("forbidden", {
            message: "Your own cedula is not on file; an admin adds it from the panel.",
            details: { reason: "staff_cedula_required" },
          });
        }
      }
      // an active session keeps its cookie: sent again whenever the idle limit moved
      refreshSessionCookies(request, reply);

      // An app older than the API accepts is told to reload. `/config` stays open so it can find out.
      const clientVersion = request.headers[CLIENT_VERSION_HEADER];
      if (id !== "config.get" && typeof clientVersion === "string" && /^\d{1,9}$/.test(clientVersion)) {
        if (Number(clientVersion) < ctx.env.minClientVersion) {
          throw apiError("client_outdated", { details: { minClientVersion: ctx.env.minClientVersion } });
        }
      }

      const flags = await ctx.flags.all();
      if (flags.maintenance && isStateChanging(def.method) && !def.duringMaintenance) {
        throw apiError("maintenance", { retryAfter: 60 });
      }
      if (def.flag && !flags[def.flag]) throw apiError("feature_off", { details: { flag: def.flag } });

      if (def.idempotent) {
        const key = request.headers[IDEMPOTENCY_HEADER];
        if (typeof key !== "string" || !UUID.test(key)) {
          throw apiError("validation_failed", { fields: { [IDEMPOTENCY_HEADER]: key === undefined ? "required" : "invalid" } });
        }
        input.idempotencyKey = key.toLowerCase();
      }

      if (handler === null) throw apiError("not_implemented");

      input.params = schemas.params ? parseWith(schemas.params, request.params, "params") : undefined;
      input.query = schemas.query ? parseWith(schemas.query, request.query, "query") : undefined;
      input.body = schemas.body ? parseWith(schemas.body, request.body ?? {}, "body") : undefined;

      const result = await handler(input as never);
      // a session opened inside the handler's transaction gets its cookie only now that it stands
      commitSessionCookies(request, reply);
      // A handler that answered by itself (Apple Wallet's web service: 200 or 201 for a
      // registration, 204 when no pass changed, 304 when the pass did not) is left as it answered.
      if (reply.sent) return reply;
      if (def.status === 204 || result === undefined) return reply.code(def.status === 204 ? 204 : def.status).send();
      return reply.code(def.status).send(result);
    },
  });
}

export type ModuleRoutes<M extends ApiModule> = {
  /** Registers the real handler of a route this module owns. */
  handle: <K extends RouteIdOf<M>>(id: K, schemas: Schemas<K>, handler: Handler<K>) => void;
  /** Registers a route that passes every check and then answers `501 not_implemented`. */
  stub: (id: RouteIdOf<M>) => void;
};

/** The route ids the contract assigns to one module. */
export type RouteIdOf<M extends ApiModule> = { [K in RouteId]: Def<K>["module"] extends M ? K : never }[RouteId];

export function moduleRoutes<M extends ApiModule>(app: FastifyInstance, moduleName: M): ModuleRoutes<M> {
  return {
    handle: (id, schemas, handler) =>
      register(app, moduleName, id, schemas as LooseSchemas, handler as (input: never) => Promise<unknown>),
    stub: (id) => register(app, moduleName, id, {}, null),
  };
}

/** Every route id of the contract that belongs to a module, for the boot check and the tests. */
export function routeIdsOf(moduleName: ApiModule): RouteId[] {
  return (Object.keys(ROUTES) as RouteId[]).filter((id) => ROUTES[id].module === moduleName);
}
