import type { RouteId } from "@/src/contract/api";

import type { AiService } from "../ai/service";
import type { Db } from "../db/client";
import type { Env } from "../env";
import type { CounterTokens } from "../lib/countertoken";
import type { IdentityProvider } from "../identity/types";
import type { FlagStore } from "../lib/flags";
import type { PasswordHasher } from "../lib/password";
import type { PassService } from "../passes";
import type { IpRateLimiter } from "../lib/ratelimit";
import type { Clock } from "../lib/time";
import type { PaymentProvider } from "../payments/types";
import type { PushService } from "../push";
import type { OtpProvider, TurnstileVerifier } from "../otp";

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
  /** Schema 9: the wallet's payment provider (`PAYMENTS_PROVIDER`), or null when none is configured. */
  payments: PaymentProvider | null;
  /** Schema 10: the card in Apple Wallet and Google Wallet, and the card code of the counter. */
  passes: PassService;
  /** Schema 11: the identity provider (`IDENTITY_PROVIDER`), or null when none is configured. */
  identity: IdentityProvider | null;
  /** Schema 15: push notifications to the native app (`PUSH_PROVIDER`). `notify` only after a commit. */
  push: PushService;
  /** 29-Dec: the sender of sign-in codes (`LOGIN_CODE_PROVIDER`, Twilio Verify), or null when none is configured: then nobody gets in. */
  otp: OtpProvider | null;
  /** 29-Dec: the human check before a code (`TURNSTILE_*`), or null when off. */
  turnstile: TurnstileVerifier | null;
};

declare module "fastify" {
  interface FastifyInstance {
    ctx: AppContext;
    /** Route ids of the contract that have a handler or a stub. Checked against `ROUTES` at boot. */
    contractRoutes: Map<RouteId, { implemented: boolean }>;
  }
  interface FastifyRequest {
    /** The body exactly as it arrived, kept only for the providers' webhooks (`wallet.webhook`, `identity.webhook`): their signature is over these bytes. */
    rawBody?: string;
  }
  interface FastifyContextConfig {
    /** Set on every route registered from the contract. */
    routeId?: RouteId;
  }
}
