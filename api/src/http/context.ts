import type { RouteId } from "@/src/contract/api";

import type { AiService } from "../ai/service";
import type { Db } from "../db/client";
import type { Env } from "../env";
import type { CounterTokens } from "../lib/countertoken";
import type { FlagStore } from "../lib/flags";
import type { PasswordHasher } from "../lib/password";
import type { IpRateLimiter } from "../lib/ratelimit";
import type { Clock } from "../lib/time";

/**
 * Everything a handler needs that is not in the request: one object, built once at boot
 * (`server.ts`) or per test file (`test/helpers/app.ts`), reachable as `app.ctx`.
 * Nothing in the modules reads `process.env` or creates its own pool.
 */
export type AppContext = {
  env: Env;
  db: Db;
  flags: FlagStore;
  hasher: PasswordHasher;
  tokens: CounterTokens;
  ipLimiter: IpRateLimiter;
  /** The only source of "now" for handlers. Tests replace it. */
  clock: Clock;
  /** Schema 6: the AI layer (Claude, server side). Without a key it answers with the rules only. */
  ai: AiService;
};

declare module "fastify" {
  interface FastifyInstance {
    ctx: AppContext;
    /** Route ids of the contract that have a handler or a stub. Checked against `ROUTES` at boot. */
    contractRoutes: Map<RouteId, { implemented: boolean }>;
  }
  interface FastifyContextConfig {
    /** Set on every route registered from the contract. */
    routeId?: RouteId;
  }
}
