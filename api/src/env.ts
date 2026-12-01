import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Configuration, read once at boot and validated as a whole: the process either starts with
 * every value it needs or stops with one message that lists everything that is wrong.
 * Nothing here has a secret default. Local values come from `api/.env` (git-ignored, copied
 * from `.env.example`); on AWS they come from Secrets Manager through the task definition.
 */

export type NodeEnv = "development" | "test" | "production";

export type Env = {
  /**
   * `production` when NODE_ENV says so, and also whenever the public origin is https on a real
   * host and NODE_ENV is not `test`: a bundle started by hand without NODE_ENV must not come up
   * with development rules in front of real members.
   */
  nodeEnv: NodeEnv;
  isProduction: boolean;
  host: string;
  port: number;
  logLevel: string;
  /**
   * Without any `ssl*` parameter: the driver lets a URL's `sslmode` replace the `ssl` object the
   * code builds, so they are removed here and `databaseSsl` + `databaseCaFile` alone decide.
   */
  databaseUrl: string;
  /**
   * Where the migrations run: `MIGRATION_DATABASE_URL`, else `DATABASE_URL`. The owner of the tables
   * (30-Nov review, S6): the service's own `DATABASE_URL` is a member of `loyalty_service`, which
   * may not alter a table. Same TLS rules, same `ssl*` stripping.
   */
  migrationDatabaseUrl: string;
  /** `verify-full` checks the server certificate against `databaseCaFile` (mandatory in production). */
  databaseSsl: "disable" | "verify-full";
  databaseCaFile: string | null;
  dbPoolMax: number;
  /** The one origin the app is served from, e.g. `https://brujula.libertariocoffee.com`. */
  publicOrigin: string;
  /** Origins a state-changing request may come from: `publicOrigin` plus `ALLOWED_ORIGINS`. */
  allowedOrigins: string[];
  /** Cookies are `Secure` with the `__Host-` prefix when the public origin is https. */
  cookieSecure: boolean;
  /** Proxies in front of the process whose `X-Forwarded-For` hop is trusted (the ALB: 1). */
  trustProxy: number;
  passwordPepper: Buffer;
  cedulaHmacKey: Buffer;
  counterTokenKey: Buffer;
  /** Apps older than this build number get `426 client_outdated`. */
  minClientVersion: number;
  webDistDir: string;
  migrationsDir: string;
  /** First admin, created at boot only while no admin exists. They must change the password at once. */
  bootstrapAdmin: { username: string; password: string } | null;
  /** What the deploy script called this release (`RELEASE_ID`, else `APP_VERSION`). In the boot log and `/api/health/ready`. */
  releaseId: string | null;
  /**
   * Schema 6, optional: the Anthropic API key of the AI layer (`ANTHROPIC_API_KEY`; Secrets
   * Manager on AWS). Null: the API runs with the rules only (picks from the quiz, alerts from
   * low ratings), whatever the flags say. Never logged, never sent to the browser.
   */
  anthropicApiKey: string | null;
  /** `AI_MONTHLY_BUDGET_USD` (default 50): estimated spend after which every AI path stops until the month turns. */
  aiMonthlyBudgetUsd: number;
  /**
   * `AI_JOBS` (default on, off under `NODE_ENV=test`): this process runs the background work of
   * the AI layer (the comment queue and the nightly profile refresh), each guarded by a
   * PostgreSQL advisory lock so only one task of the service does it.
   */
  aiJobs: boolean;
};

export class EnvError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(
      `Configuration is not valid, the API will not start:\n${problems.map((p) => `  - ${p}`).join("\n")}\n` +
        "Local development: copy api/.env.example to api/.env. Production: the values come from Secrets Manager.",
    );
    this.name = "EnvError";
    this.problems = problems;
  }
}

/** Every local default in `.env.example` starts with this, so production can refuse them by name. */
export const DEV_ONLY_PREFIX = "dev-only-";

const MIN_SECRET_LENGTH = 32;

type Source = Record<string, string | undefined>;

function read(source: Source, name: string): string | undefined {
  const value = source[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/** True for an https origin on a host other than this machine: somewhere real people can reach. */
function isRemoteHttps(origin: string): boolean {
  if (!origin.startsWith("https://")) return false;
  const host = new URL(origin).hostname.toLowerCase();
  return !(host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]");
}

/** Query parameters of a PostgreSQL URL that would configure TLS behind the code's back. */
const SSL_URL_PARAMS = new Set(["sslmode", "sslrootcert", "sslcert", "sslkey", "ssl", "uselibpqcompat", "sslnegotiation"]);

/** The URL without its `ssl*` parameters, and the `sslmode` it carried (lower case), if any. */
export function splitDatabaseUrl(url: string): { url: string; sslmode: string | null } {
  const mark = url.indexOf("?");
  if (mark < 0) return { url, sslmode: null };
  let sslmode: string | null = null;
  const kept: string[] = [];
  for (const pair of url.slice(mark + 1).split("&")) {
    if (!pair) continue;
    const [rawKey = "", rawValue = ""] = pair.split("=");
    const key = rawKey.toLowerCase();
    if (key === "sslmode") {
      try {
        sslmode = decodeURIComponent(rawValue).toLowerCase();
      } catch {
        sslmode = rawValue.toLowerCase();
      }
    }
    if (!SSL_URL_PARAMS.has(key)) kept.push(pair);
  }
  return { url: kept.length > 0 ? `${url.slice(0, mark)}?${kept.join("&")}` : url.slice(0, mark), sslmode };
}

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function loadEnv(source: Source = process.env): Env {
  const problems: string[] = [];

  // The origin first: it decides how strict everything after it is.
  const rawOrigin = read(source, "PUBLIC_ORIGIN");
  let publicOrigin = "";
  if (!rawOrigin) problems.push("PUBLIC_ORIGIN is missing (e.g. http://localhost:5173)");
  else {
    const parsed = originOf(rawOrigin);
    if (!parsed) problems.push("PUBLIC_ORIGIN must be an http(s) origin");
    else publicOrigin = parsed;
  }

  const rawNodeEnv = read(source, "NODE_ENV") ?? "development";
  if (rawNodeEnv !== "development" && rawNodeEnv !== "test" && rawNodeEnv !== "production") {
    problems.push(`NODE_ENV must be development, test or production (got "${rawNodeEnv}")`);
  }
  const declaredEnv = (["development", "test", "production"].includes(rawNodeEnv) ? rawNodeEnv : "development") as NodeEnv;
  // Fail closed: served over https on a real host means production rules, whether or not
  // NODE_ENV was set. Only an explicit `test` (the suite) is spared.
  const nodeEnv: NodeEnv = declaredEnv !== "test" && publicOrigin !== "" && isRemoteHttps(publicOrigin) ? "production" : declaredEnv;
  const isProduction = nodeEnv === "production";

  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const raw = read(source, name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push(`${name} must be an integer between ${min} and ${max}`);
      return fallback;
    }
    return value;
  };

  const rawDatabaseUrl = read(source, "DATABASE_URL") ?? "";
  if (!rawDatabaseUrl) problems.push("DATABASE_URL is missing");
  else if (!/^postgres(ql)?:\/\//.test(rawDatabaseUrl)) problems.push("DATABASE_URL must start with postgres://");
  const { url: databaseUrl, sslmode: urlSslMode } = splitDatabaseUrl(rawDatabaseUrl);
  const rawMigrationUrl = read(source, "MIGRATION_DATABASE_URL");
  if (rawMigrationUrl !== undefined && !/^postgres(ql)?:\/\//.test(rawMigrationUrl)) problems.push("MIGRATION_DATABASE_URL must start with postgres://");
  const migration = rawMigrationUrl === undefined ? { url: databaseUrl, sslmode: urlSslMode } : splitDatabaseUrl(rawMigrationUrl);

  const rawSsl = read(source, "DATABASE_SSL") ?? (isProduction ? "verify-full" : "disable");
  if (rawSsl !== "disable" && rawSsl !== "verify-full") {
    problems.push('DATABASE_SSL must be "disable" or "verify-full"');
  }
  const databaseSsl = rawSsl === "verify-full" ? "verify-full" : "disable";
  if (isProduction && databaseSsl !== "verify-full") {
    problems.push("DATABASE_SSL must be verify-full in production (RDS runs with rds.force_ssl)");
  }
  // The URL may repeat what DATABASE_SSL says; it may never say something weaker or different.
  // (`no-verify`, `require` and `prefer` all skip the certificate check inside the driver.)
  if (urlSslMode !== null && urlSslMode !== databaseSsl) {
    problems.push(`DATABASE_URL carries sslmode=${urlSslMode.replace(/[^a-z-]/g, "?").slice(0, 20)}, but DATABASE_SSL is ${databaseSsl}: remove it from the URL or make it ${databaseSsl}`);
  }
  if (rawMigrationUrl !== undefined && migration.sslmode !== null && migration.sslmode !== databaseSsl) {
    problems.push(`MIGRATION_DATABASE_URL carries sslmode=${migration.sslmode.replace(/[^a-z-]/g, "?").slice(0, 20)}, but DATABASE_SSL is ${databaseSsl}: remove it from the URL or make it ${databaseSsl}`);
  }
  const databaseCaFile = read(source, "DATABASE_CA_FILE") ?? null;
  if (databaseSsl === "verify-full") {
    if (!databaseCaFile) problems.push("DATABASE_CA_FILE is missing (path of the RDS CA bundle)");
    else if (!existsSync(databaseCaFile)) problems.push(`DATABASE_CA_FILE does not exist: ${databaseCaFile}`);
  }

  if (isProduction && publicOrigin && !publicOrigin.startsWith("https://")) {
    problems.push("PUBLIC_ORIGIN must be https in production");
  }
  const allowedOrigins = new Set<string>(publicOrigin ? [publicOrigin] : []);
  for (const item of (read(source, "ALLOWED_ORIGINS") ?? "").split(",")) {
    const value = item.trim();
    if (!value) continue;
    const parsed = originOf(value);
    if (!parsed) problems.push(`ALLOWED_ORIGINS has an entry that is not an origin: "${value}"`);
    else if (isProduction && !parsed.startsWith("https://")) {
      problems.push(`ALLOWED_ORIGINS must be https in production: "${value}"`);
    } else allowedOrigins.add(parsed);
  }

  const secret = (name: string): Buffer => {
    const value = read(source, name);
    if (!value) {
      problems.push(`${name} is missing`);
      return Buffer.alloc(0);
    }
    if (value.length < MIN_SECRET_LENGTH) {
      problems.push(`${name} must be at least ${MIN_SECRET_LENGTH} characters`);
    }
    if (isProduction && value.startsWith(DEV_ONLY_PREFIX)) {
      problems.push(`${name} still holds the local development value`);
    }
    return Buffer.from(value, "utf8");
  };
  const passwordPepper = secret("PASSWORD_PEPPER");
  const cedulaHmacKey = secret("CEDULA_HMAC_KEY");
  const counterTokenKey = secret("COUNTER_TOKEN_KEY");
  if (
    isProduction &&
    passwordPepper.length > 0 &&
    (passwordPepper.equals(cedulaHmacKey) || passwordPepper.equals(counterTokenKey) || cedulaHmacKey.equals(counterTokenKey))
  ) {
    problems.push("PASSWORD_PEPPER, CEDULA_HMAC_KEY and COUNTER_TOKEN_KEY must be three different values");
  }

  const bootstrapUsername = read(source, "BOOTSTRAP_ADMIN_USERNAME");
  const bootstrapPassword = read(source, "BOOTSTRAP_ADMIN_PASSWORD");
  let bootstrapAdmin: Env["bootstrapAdmin"] = null;
  if (bootstrapUsername || bootstrapPassword) {
    if (!bootstrapUsername || !bootstrapPassword) {
      problems.push("BOOTSTRAP_ADMIN_USERNAME and BOOTSTRAP_ADMIN_PASSWORD go together");
    } else if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(bootstrapUsername)) {
      problems.push("BOOTSTRAP_ADMIN_USERNAME must be 3 to 32 of a-z 0-9 . _ -");
    } else if (bootstrapPassword.length < 12) {
      problems.push("BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters");
    } else if (isProduction && bootstrapPassword.startsWith(DEV_ONLY_PREFIX)) {
      problems.push("BOOTSTRAP_ADMIN_PASSWORD still holds the local development value");
    } else {
      bootstrapAdmin = { username: bootstrapUsername, password: bootstrapPassword };
    }
  }

  // The AI layer is optional: without a key the API serves the rules only. A key is never checked
  // against the network here (no call at boot), only for shape, and never printed.
  const rawAnthropicKey = read(source, "ANTHROPIC_API_KEY");
  let anthropicApiKey: string | null = null;
  if (rawAnthropicKey !== undefined) {
    if (!/^[\x21-\x7e]{20,300}$/.test(rawAnthropicKey)) problems.push("ANTHROPIC_API_KEY does not look like an API key (leave it empty to run without the AI layer)");
    else if (isProduction && rawAnthropicKey.startsWith(DEV_ONLY_PREFIX)) problems.push("ANTHROPIC_API_KEY still holds a local development value");
    else anthropicApiKey = rawAnthropicKey;
  }
  const rawBudget = read(source, "AI_MONTHLY_BUDGET_USD");
  let aiMonthlyBudgetUsd = 50;
  if (rawBudget !== undefined) {
    const value = Number(rawBudget);
    if (!Number.isFinite(value) || value < 0 || value > 100_000) problems.push("AI_MONTHLY_BUDGET_USD must be a number of dollars between 0 and 100000");
    else aiMonthlyBudgetUsd = value;
  }
  const rawJobs = read(source, "AI_JOBS");
  if (rawJobs !== undefined && rawJobs !== "on" && rawJobs !== "off") problems.push('AI_JOBS must be "on" or "off"');
  const aiJobs = rawJobs === undefined ? nodeEnv !== "test" : rawJobs === "on";

  const rawRelease = read(source, "RELEASE_ID") ?? read(source, "APP_VERSION");
  const releaseId = rawRelease && /^[\w.:@+-]{1,80}$/.test(rawRelease) ? rawRelease : null;

  const env: Env = {
    nodeEnv,
    isProduction,
    host: read(source, "HOST") ?? (isProduction ? "0.0.0.0" : "127.0.0.1"),
    port: integer("PORT", 8787, 1, 65535),
    logLevel: read(source, "LOG_LEVEL") ?? (nodeEnv === "test" ? "silent" : "info"),
    databaseUrl,
    migrationDatabaseUrl: migration.url,
    databaseSsl,
    databaseCaFile,
    dbPoolMax: integer("DB_POOL_MAX", 10, 1, 50),
    publicOrigin,
    allowedOrigins: [...allowedOrigins],
    cookieSecure: publicOrigin.startsWith("https://"),
    trustProxy: integer("TRUST_PROXY", 1, 0, 5),
    passwordPepper,
    cedulaHmacKey,
    counterTokenKey,
    minClientVersion: integer("MIN_CLIENT_VERSION", 0, 0, 1_000_000_000),
    webDistDir: path.resolve(read(source, "WEB_DIST_DIR") ?? "../web/dist"),
    migrationsDir: path.resolve(read(source, "MIGRATIONS_DIR") ?? "./migrations"),
    bootstrapAdmin,
    releaseId,
    anthropicApiKey,
    aiMonthlyBudgetUsd,
    aiJobs,
  };

  if (!["fatal", "error", "warn", "info", "debug", "trace", "silent"].includes(env.logLevel)) {
    problems.push("LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent");
  }

  if (problems.length > 0) throw new EnvError(problems);
  return env;
}
