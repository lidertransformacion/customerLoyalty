import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureBootstrapAdmin } from "../src/db/bootstrap";
import { sslConfig } from "../src/db/client";
import { DEV_ONLY_PREFIX, EnvError, loadEnv, splitDatabaseUrl } from "../src/env";
import { createTestApp, type TestApp } from "./helpers/app";
import { TEST_SOURCE, testEnv } from "./helpers/env";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

describe("the first admin", () => {
  const configured = () => testEnv({ DATABASE_URL: t.database.url, BOOTSTRAP_ADMIN_USERNAME: "santiago", BOOTSTRAP_ADMIN_PASSWORD: "una-clave-inicial-larga" });

  it("is not created unless it is configured", async () => {
    expect(await ensureBootstrapAdmin(t.db, t.env, t.hasher, new Date())).toBe("not_configured");
    expect(await t.db.selectFrom("staff_users").select("id").execute()).toHaveLength(0);
  });

  it("is created once, hashed, and must change the password at first sign-in", async () => {
    expect(await ensureBootstrapAdmin(t.db, configured(), t.hasher, new Date())).toBe("created");
    const admin = await t.db.selectFrom("staff_users").selectAll().where("username", "=", "santiago").executeTakeFirstOrThrow();
    expect(admin).toMatchObject({ role: "admin", active: true, must_change_password: true });
    expect(admin.password_hash).toMatch(/^\$argon2id\$/);
    expect(admin.password_hash).not.toContain("una-clave-inicial-larga");
    expect(await t.hasher.verify("una-clave-inicial-larga", admin.password_hash ?? "")).toBe(true);
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "staff.bootstrapped").execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "system", target_type: "staff", target_id: admin.id });
    expect(JSON.stringify(audit[0])).not.toContain("una-clave-inicial-larga");
  });

  it("does nothing while an admin exists, whatever the variables say", async () => {
    const other = testEnv({ DATABASE_URL: t.database.url, BOOTSTRAP_ADMIN_USERNAME: "intruso", BOOTSTRAP_ADMIN_PASSWORD: "otra-clave-inicial-larga" });
    expect(await ensureBootstrapAdmin(t.db, other, t.hasher, new Date())).toBe("exists");
    expect(await ensureBootstrapAdmin(t.db, configured(), t.hasher, new Date())).toBe("exists");
    expect((await t.db.selectFrom("staff_users").select("username").execute()).map((row) => row.username)).toEqual(["santiago"]);
  });

  it("two tasks booting at once create one admin", async () => {
    const fresh = await createTestApp();
    const env = testEnv({ DATABASE_URL: fresh.database.url, BOOTSTRAP_ADMIN_USERNAME: "santiago", BOOTSTRAP_ADMIN_PASSWORD: "una-clave-inicial-larga" });
    const results = await Promise.all([1, 2, 3].map(() => ensureBootstrapAdmin(fresh.db, env, fresh.hasher, new Date())));
    expect(results.sort()).toEqual(["created", "exists", "exists"]);
    expect(await fresh.db.selectFrom("staff_users").select("id").execute()).toHaveLength(1);
    await fresh.close();
  });
});

describe("configuration fails closed", () => {
  const production: Record<string, string> = {
    ...TEST_SOURCE,
    NODE_ENV: "production",
    PUBLIC_ORIGIN: "https://brujula.libertariocoffee.com",
    DATABASE_SSL: "verify-full",
    DATABASE_CA_FILE: __filename,
    PASSWORD_PEPPER: "p".repeat(48),
    CEDULA_HMAC_KEY: "c".repeat(48),
    COUNTER_TOKEN_KEY: "t".repeat(48),
  };

  const problemsOf = (source: Record<string, string | undefined>): string[] => {
    try {
      loadEnv(source);
      return [];
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      return (error as EnvError).problems;
    }
  };

  it("a complete production configuration loads, with Secure cookies and TLS to the database", () => {
    const env = loadEnv(production);
    expect(env).toMatchObject({ isProduction: true, cookieSecure: true, databaseSsl: "verify-full", host: "0.0.0.0", trustProxy: 1, logLevel: "info" });
    expect(env.allowedOrigins).toEqual(["https://brujula.libertariocoffee.com"]);
  });

  it("refuses to start in production without each secret, naming all that are missing at once", () => {
    const { PASSWORD_PEPPER: _a, CEDULA_HMAC_KEY: _b, COUNTER_TOKEN_KEY: _c, ...without } = production;
    expect(problemsOf(without)).toEqual(["PASSWORD_PEPPER is missing", "CEDULA_HMAC_KEY is missing", "COUNTER_TOKEN_KEY is missing"]);
  });

  it("refuses the local development values in production", () => {
    const problems = problemsOf({
      ...production,
      PASSWORD_PEPPER: `${DEV_ONLY_PREFIX}pepper-0000000000000000000000000000`,
      BOOTSTRAP_ADMIN_USERNAME: "admin",
      BOOTSTRAP_ADMIN_PASSWORD: `${DEV_ONLY_PREFIX}admin-brujula`,
    });
    expect(problems).toContain("PASSWORD_PEPPER still holds the local development value");
    expect(problems).toContain("BOOTSTRAP_ADMIN_PASSWORD still holds the local development value");
  });

  it("refuses short keys, and the same key used three times", () => {
    expect(problemsOf({ ...production, CEDULA_HMAC_KEY: "short" })).toContain("CEDULA_HMAC_KEY must be at least 32 characters");
    const same = "s".repeat(48);
    expect(problemsOf({ ...production, PASSWORD_PEPPER: same, CEDULA_HMAC_KEY: same, COUNTER_TOKEN_KEY: same })).toContain(
      "PASSWORD_PEPPER, CEDULA_HMAC_KEY and COUNTER_TOKEN_KEY must be three different values",
    );
  });

  it("refuses plain http and an unverified database connection in production", () => {
    expect(problemsOf({ ...production, PUBLIC_ORIGIN: "http://brujula.libertariocoffee.com" })).toContain("PUBLIC_ORIGIN must be https in production");
    expect(problemsOf({ ...production, ALLOWED_ORIGINS: "http://localhost:5173" })).toContain('ALLOWED_ORIGINS must be https in production: "http://localhost:5173"');
    expect(problemsOf({ ...production, DATABASE_SSL: "disable" })).toContain("DATABASE_SSL must be verify-full or verify-ca in production");
    const { DATABASE_CA_FILE: _ca, ...noCa } = production;
    expect(problemsOf(noCa)).toContain("DATABASE_CA_FILE is missing (path of the database's CA bundle)");
    expect(problemsOf({ ...production, DATABASE_CA_FILE: "/nope/rds.pem" })).toContain("DATABASE_CA_FILE does not exist: /nope/rds.pem");
    expect(problemsOf({ ...production, DATABASE_SSL: "require" })).toContain('DATABASE_SSL must be "disable", "verify-ca" or "verify-full"');
  });

  it("verify-ca: a pinned CA, accepted in production, still needs its file", () => {
    expect(loadEnv({ ...production, DATABASE_SSL: "verify-ca" }).databaseSsl).toBe("verify-ca");
    const { DATABASE_CA_FILE: _ca, ...noCa } = production;
    expect(problemsOf({ ...noCa, DATABASE_SSL: "verify-ca" })).toContain("DATABASE_CA_FILE is missing (path of the database's CA bundle)");
    const caFile = production.DATABASE_CA_FILE ?? null;
    const pinned = sslConfig({ databaseSsl: "verify-ca", databaseCaFile: caFile }) as { rejectUnauthorized: boolean; checkServerIdentity?: () => unknown };
    expect(pinned.rejectUnauthorized).toBe(true);
    expect(pinned.checkServerIdentity?.()).toBeUndefined();
    const full = sslConfig({ databaseSsl: "verify-full", databaseCaFile: caFile }) as { rejectUnauthorized: boolean; checkServerIdentity?: unknown };
    expect(full.rejectUnauthorized).toBe(true);
    expect(full.checkServerIdentity).toBeUndefined();
  });

  it("an https origin on a real host means production rules, whatever NODE_ENV says or does not say", () => {
    // the reviewer's case: the bundle run by hand, NODE_ENV forgotten, the three dev-only keys, no TLS to the database
    const forgotten: Record<string, string | undefined> = {
      ...TEST_SOURCE,
      NODE_ENV: undefined,
      PUBLIC_ORIGIN: "https://brujula.libertariocoffee.com",
      PASSWORD_PEPPER: `${DEV_ONLY_PREFIX}pepper-0000000000000000000000000000`,
      CEDULA_HMAC_KEY: `${DEV_ONLY_PREFIX}cedula-hmac-11111111111111111111111`,
      COUNTER_TOKEN_KEY: `${DEV_ONLY_PREFIX}counter-token-222222222222222222222`,
    };
    for (const nodeEnv of [undefined, "development"]) {
      const problems = problemsOf({ ...forgotten, NODE_ENV: nodeEnv });
      expect(problems, String(nodeEnv)).toContain("DATABASE_SSL must be verify-full or verify-ca in production");
      expect(problems).toContain("PASSWORD_PEPPER still holds the local development value");
      expect(problems).toContain("CEDULA_HMAC_KEY still holds the local development value");
      expect(problems).toContain("COUNTER_TOKEN_KEY still holds the local development value");
    }
    // with everything in order it starts, and says it is production
    const { NODE_ENV: _env, ...unset } = production;
    expect(loadEnv(unset)).toMatchObject({ nodeEnv: "production", isProduction: true, host: "0.0.0.0" });
    // https on this machine (a local proxy) and plain http stay development
    expect(loadEnv({ ...TEST_SOURCE, NODE_ENV: undefined, PUBLIC_ORIGIN: "https://localhost:8443" })).toMatchObject({ nodeEnv: "development", cookieSecure: true });
    expect(loadEnv({ ...TEST_SOURCE, NODE_ENV: undefined })).toMatchObject({ nodeEnv: "development", isProduction: false });
    // the suite itself: an explicit `test` is spared
    expect(loadEnv({ ...TEST_SOURCE, PUBLIC_ORIGIN: "https://brujula.example.test" })).toMatchObject({ nodeEnv: "test", isProduction: false });
  });

  it("the URL cannot weaken the TLS that DATABASE_SSL promises", () => {
    const withMode = (mode: string) => ({ ...production, DATABASE_URL: `postgres://loyalty_app:secret-pw@db.internal:5432/loyalty?sslmode=${mode}` });
    for (const mode of ["no-verify", "disable", "require", "prefer", "allow", "verify-ca", "NO-VERIFY"]) {
      const problems = problemsOf(withMode(mode));
      expect(problems.join("\n"), mode).toContain(`DATABASE_URL carries sslmode=${mode.toLowerCase()}, but DATABASE_SSL is verify-full`);
      expect(problems.join("\n")).not.toContain("secret-pw");
    }
    // saying the same thing twice is fine, and the driver never sees the URL's version of it
    const env = loadEnv({
      ...production,
      DATABASE_URL: "postgres://loyalty_app:p%40ss@db.internal:5432/loyalty?sslmode=verify-full&sslrootcert=/app/certs/rds.pem&application_name=x",
    });
    expect(env.databaseSsl).toBe("verify-full");
    expect(env.databaseUrl).toBe("postgres://loyalty_app:p%40ss@db.internal:5432/loyalty?application_name=x");
    // locally the same rule: a URL that asks for TLS while DATABASE_SSL says disable is a contradiction
    expect(problemsOf({ ...TEST_SOURCE, DATABASE_URL: `${TEST_SOURCE.DATABASE_URL}?sslmode=require` }).join("\n")).toContain("but DATABASE_SSL is disable");
    expect(splitDatabaseUrl("postgres://u:p@h/db")).toEqual({ url: "postgres://u:p@h/db", sslmode: null });
    expect(splitDatabaseUrl("postgres://u:p@h/db?ssl=true&sslmode=no-verify")).toEqual({ url: "postgres://u:p@h/db", sslmode: "no-verify" });
  });

  it("what pg would do with the URL as it arrived, and what it does with ours", async () => {
    // the hole: the driver lets the URL's sslmode replace the code's ssl object
    const { default: pg } = await import("pg");
    const strict = { ca: "x", rejectUnauthorized: true };
    const raw = new pg.Client({ connectionString: "postgres://u:p@h/db?sslmode=no-verify", ssl: strict });
    expect((raw as unknown as { ssl: unknown }).ssl).toEqual({ rejectUnauthorized: false });
    const ours = new pg.Client({ connectionString: splitDatabaseUrl("postgres://u:p@h/db?sslmode=no-verify").url, ssl: strict });
    expect((ours as unknown as { ssl: unknown }).ssl).toEqual(strict);
  });

  it("names the release the deploy script gave it, and ignores nonsense", () => {
    expect(loadEnv({ ...TEST_SOURCE, RELEASE_ID: "20261129-1432-a1b2c3d" }).releaseId).toBe("20261129-1432-a1b2c3d");
    expect(loadEnv({ ...TEST_SOURCE, APP_VERSION: "a1b2c3d" }).releaseId).toBe("a1b2c3d");
    expect(loadEnv({ ...TEST_SOURCE, RELEASE_ID: "two words\n{}" }).releaseId).toBeNull();
    expect(loadEnv(TEST_SOURCE).releaseId).toBeNull();
  });

  it("needs the secrets in development too: there is no built-in default to fall back on", () => {
    expect(problemsOf({ NODE_ENV: "development" })).toEqual([
      "PUBLIC_ORIGIN is missing (e.g. http://localhost:5173)",
      "DATABASE_URL is missing",
      "PASSWORD_PEPPER is missing",
      "CEDULA_HMAC_KEY is missing",
      "COUNTER_TOKEN_KEY is missing",
    ]);
  });

  it("the message names variables and reasons, never values", () => {
    try {
      loadEnv({ ...production, PASSWORD_PEPPER: "tiny-secret-value", DATABASE_URL: "mysql://user:hunter2@host/db" });
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("the API will not start");
      expect(message).not.toContain("tiny-secret-value");
      expect(message).not.toContain("hunter2");
    }
  });

  it("rejects nonsense early", () => {
    expect(problemsOf({ ...TEST_SOURCE, NODE_ENV: "staging" })[0]).toContain("NODE_ENV must be");
    expect(problemsOf({ ...TEST_SOURCE, PORT: "99999" })).toContain("PORT must be an integer between 1 and 65535");
    expect(problemsOf({ ...TEST_SOURCE, PUBLIC_ORIGIN: "javascript:alert(1)" })).toContain("PUBLIC_ORIGIN must be an http(s) origin");
    expect(problemsOf({ ...TEST_SOURCE, BOOTSTRAP_ADMIN_USERNAME: "admin" })).toContain("BOOTSTRAP_ADMIN_USERNAME and BOOTSTRAP_ADMIN_PASSWORD go together");
    expect(problemsOf({ ...TEST_SOURCE, LOG_LEVEL: "loud" })).toContain("LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent");
  });

  it("the example file is complete and holds only local values", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const example = readFileSync(path.resolve(__dirname, "../.env.example"), "utf8");
    const source: Record<string, string> = {};
    for (const line of example.split("\n")) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line);
      if (match?.[1]) source[match[1]] = match[2] ?? "";
    }
    const env = loadEnv(source);
    expect(env).toMatchObject({ nodeEnv: "development", cookieSecure: false, databaseSsl: "disable", bootstrapAdmin: null });
    for (const name of ["PASSWORD_PEPPER", "CEDULA_HMAC_KEY", "COUNTER_TOKEN_KEY", "SEED_ADMIN_PASSWORD", "SEED_LEAD_PASSWORD", "SEED_CASHIER_PASSWORD"]) {
      expect(source[name]?.startsWith(DEV_ONLY_PREFIX), name).toBe(true);
    }
    // and production would refuse every one of them
    expect(problemsOf({ ...production, PASSWORD_PEPPER: source.PASSWORD_PEPPER, CEDULA_HMAC_KEY: source.CEDULA_HMAC_KEY, COUNTER_TOKEN_KEY: source.COUNTER_TOKEN_KEY }).filter((problem) => problem.includes("local development value"))).toHaveLength(3);
  });
});
