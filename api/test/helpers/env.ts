import path from "node:path";

import { loadEnv, type Env } from "../../src/env";

/**
 * The configuration tests run with. Fixed, obviously fake keys: a test never reads api/.env,
 * so a developer's local file cannot change a test result.
 */

/** Where the Compose database listens. Override with TEST_DATABASE_URL (any PostgreSQL 17 whose user may create databases). */
export const ADMIN_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://loyalty:loyalty-local-only@127.0.0.1:54329/loyalty";

export const TEST_ORIGIN = "http://localhost:5173";

export const API_ROOT = path.resolve(__dirname, "../..");

export const TEST_SOURCE: Record<string, string> = {
  NODE_ENV: "test",
  LOG_LEVEL: "info",
  DATABASE_URL: ADMIN_DATABASE_URL,
  DATABASE_SSL: "disable",
  PUBLIC_ORIGIN: TEST_ORIGIN,
  ALLOWED_ORIGINS: "",
  TRUST_PROXY: "1",
  PASSWORD_PEPPER: "test-only-pepper-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  CEDULA_HMAC_KEY: "test-only-cedula-hmac-bbbbbbbbbbbbbbbbbbbbbbbbb",
  COUNTER_TOKEN_KEY: "test-only-counter-token-ccccccccccccccccccccccc",
  // schema 10: signs the Wallet card code; Apple and Google stay unconfigured unless a test sets them
  WALLET_CARD_CODE_SECRET: "test-only-wallet-card-code-ddddddddddddddddddd",
  MIGRATIONS_DIR: path.join(API_ROOT, "migrations"),
  // a folder that does not exist: tests that want the PWA served point this somewhere else
  WEB_DIST_DIR: path.join(API_ROOT, "test", ".no-web-dist"),
};

export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({ ...TEST_SOURCE, ...overrides });
}
