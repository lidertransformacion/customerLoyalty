import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { OTP_DAILY_LIMIT_DEFAULT, OTP_DEFAULT_COUNTRY } from "@/src/data/rules";

import { isKnownCountry } from "./lib/phone";

/**
 * Configuration, read once at boot and validated as a whole: the process either starts with
 * every value it needs or stops with one message that lists everything that is wrong.
 * Nothing here has a secret default. Local values come from `api/.env` (git-ignored, copied
 * from `.env.example`); on AWS they come from Secrets Manager through the task definition.
 */

export type NodeEnv = "development" | "test" | "production";

export type DatabaseSsl = "disable" | "verify-ca" | "verify-full";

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
  /**
   * `verify-full` checks the server certificate against `databaseCaFile` and its host name (RDS).
   * `verify-ca` checks the chain against `databaseCaFile` only, like libpq's mode of that name: for
   * a server whose certificate names another host (Railway's TCP proxy presents one made for
   * `localhost`), with a CA file that holds that server's own CA and nothing else. Production
   * accepts either; never `disable`.
   */
  databaseSsl: DatabaseSsl;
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
  /**
   * Schema 9, the wallet's payment provider (`PAYMENTS_PROVIDER`). Null: none, and top-ups are
   * off whatever the `payments` flag says. `sandbox` is refused in production; `wompi` needs its
   * four keys (Secrets Manager on AWS), and in production only Wompi's production environment.
   */
  payments: PaymentsConfig | null;
  /** Schema 10: the member's card in Apple Wallet and Google Wallet (`src/passes/README.md`). */
  walletPasses: WalletPassesConfig;
  /**
   * Schema 11, the identity provider (`IDENTITY_PROVIDER`, `src/identity/README.md`). Null: none,
   * and `GET /me/identity` says `enabled: false` whatever the `identity_verification` flag says.
   * `sandbox` is refused in production; `didit` needs its three values (Secrets Manager on AWS).
   */
  identity: IdentityConfig | null;
  /**
   * Schema 15, the push provider of the native app (`PUSH_PROVIDER`; `modules/README.md`, «Push notifications»). Null:
   * none, and nothing is sent whatever the `push_notifications` flag says (devices still register).
   * `log` is refused in production; `expo` takes an optional `EXPO_ACCESS_TOKEN` (Secrets Manager
   * on AWS), never logged.
   */
  push: PushConfig | null;
  /**
   * 21-Dec / 29-Dec, the sender of sign-in codes (`LOGIN_CODE_PROVIDER`; `src/otp`). Null: none, and
   * `POST /auth/code` answers `503 login_code_unavailable`: nobody can sign in or sign up (the door
   * is the code). `log` is refused in production: it writes the code to the console and sends
   * nothing. `twilio` is Twilio Verify (`TWILIO_VERIFY_SERVICE_SID` with an API key `SK…` and its
   * secret; never the account's auth token), by SMS or WhatsApp (`LOGIN_CODE_CHANNEL`).
   */
  loginCodes: LoginCodesConfig | null;
  /** 29-Dec: the rest of the door by phone: the countries codes go to, the house's daily cap and the human check. */
  otp: OtpSettings;
};

export type PushConfig = { provider: "log" } | { provider: "expo"; expo: { accessToken: string | null } };

export type LoginCodesConfig = { provider: "log" } | { provider: "twilio"; channel: "sms" | "whatsapp"; verify: TwilioVerifyConfig };

/** Twilio Verify (29-Dec; `src/otp/twilio-verify.ts`): the Verify service and an API key. Values checked for shape only, never printed. */
export type TwilioVerifyConfig = { serviceSid: string; keySid: string; keySecret: string };

export type OtpSettings = {
  /** `OTP_ALLOWED_COUNTRIES`: ISO 3166-1 alpha-2, in the order the app's selector shows them. Default `OTP_DEFAULT_COUNTRY` alone. */
  allowedCountries: string[];
  /** `OTP_DAILY_LIMIT`: codes the whole house sends in 24 hours (each costs money). */
  dailyLimit: number;
  /** `TURNSTILE_SECRET_KEY` + `TURNSTILE_SITE_KEY` (Cloudflare Turnstile), or null: no human check before a code. */
  turnstile: { secretKey: string; siteKey: string } | null;
  /**
   * `LOGIN_CODE_EMAIL=on` (29-Dec, Santiago): a code may also go to an email, so a verified email
   * opens the account and an email joins an account only with its code. With Twilio the Verify
   * service needs its email channel (SendGrid) configured; off by default.
   */
  emailDoor: boolean;
};

export type IdentityConfig =
  | { provider: "sandbox" }
  | { provider: "didit"; didit: { apiKey: string; webhookSecret: string; workflowId: string; baseUrl: string } };

/**
 * Schema 10. Each part is optional: without `WALLET_CARD_CODE_SECRET` no card code is issued nor
 * accepted at the counter; without the Apple values `passes.get` says `apple.available: false`;
 * without the Google values, `google.available: false`.
 */
export type WalletPassesConfig = {
  /** `WALLET_CARD_CODE_SECRET`: signs the card code (`BRJ1.`) and derives each Apple pass's token. */
  cardCodeKey: Buffer | null;
  apple: AppleWalletConfig | null;
  google: GoogleWalletConfig | null;
  /** `APPLE_PASS_MODEL_DIR`: pass.json template and images (default `./src/passes/apple-model`). */
  appleModelDir: string;
  /** `WALLET_STRIPS_DIR`: the card's band for both passes, made by `scripts/wallet-strips.mjs` (default `./src/passes/strips`). */
  stripsDir: string;
};

export type AppleWalletConfig = {
  /** `APPLE_TEAM_ID`, ten characters. */
  teamId: string;
  /** `APPLE_PASS_TYPE_ID`, e.g. `pass.co.libertariocoffee.brujula`; also the APNs topic. */
  passTypeId: string;
  /** PEM text of the Pass Type ID certificate, its private key and Apple's WWDR (G4) certificate. */
  certPem: string;
  keyPem: string;
  keyPassphrase: string | null;
  wwdrPem: string;
};

export type GoogleWalletConfig = {
  /** `GOOGLE_WALLET_ISSUER_ID`: digits, from the Google Pay & Wallet Console. */
  issuerId: string;
  /** From `GOOGLE_WALLET_SA_KEY_JSON` (the service account's JSON key). */
  serviceAccountEmail: string;
  privateKeyPem: string;
};

export type PaymentsConfig =
  | { provider: "sandbox" }
  | {
      provider: "wompi";
      wompi: { environment: "sandbox" | "production"; publicKey: string; privateKey: string; eventsSecret: string; integritySecret: string };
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

const TWILIO_NAMES = ["TWILIO_VERIFY_SERVICE_SID", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET"] as const;

/**
 * Twilio Verify (29-Dec; `src/otp/twilio-verify.ts`): the Verify service (`VA…`, created once in
 * the Twilio console, never by this code) and an API key (`SK…` and its secret: revocable on its
 * own; the account's auth token is not accepted). Each value is checked for its shape only; none
 * is ever printed.
 */
function readTwilioVerify(source: Source, problems: string[]): TwilioVerifyConfig | null {
  const before = problems.length;
  const sid = (name: string, prefix: string): string | undefined => {
    const value = read(source, name);
    if (value === undefined) problems.push(`${name} is missing (LOGIN_CODE_PROVIDER=twilio)`);
    else if (!new RegExp(`^${prefix}[0-9a-f]{32}$`).test(value)) problems.push(`${name} does not look like a Twilio sid (${prefix} and 32 hex characters)`);
    return value;
  };
  const serviceSid = sid("TWILIO_VERIFY_SERVICE_SID", "VA");
  const keySid = sid("TWILIO_API_KEY_SID", "SK");
  const keySecret = read(source, "TWILIO_API_KEY_SECRET");
  if (keySecret === undefined) problems.push("TWILIO_API_KEY_SECRET is missing (LOGIN_CODE_PROVIDER=twilio)");
  else if (!/^[\x21-\x7e]{16,200}$/.test(keySecret)) problems.push("TWILIO_API_KEY_SECRET does not look like a Twilio API key secret");
  if (read(source, "TWILIO_AUTH_TOKEN") !== undefined) problems.push("TWILIO_AUTH_TOKEN is not used: Verify signs in with an API key (TWILIO_API_KEY_SID + TWILIO_API_KEY_SECRET)");
  if (problems.length > before || serviceSid === undefined || keySid === undefined || keySecret === undefined) return null;
  return { serviceSid, keySid, keySecret };
}

/** `OTP_ALLOWED_COUNTRIES=CO,MX,CR`: upper-case ISO 3166-1 alpha-2 codes, in the order given, without repeats. */
function readCountries(source: Source, problems: string[]): string[] {
  const raw = read(source, "OTP_ALLOWED_COUNTRIES");
  if (raw === undefined) return [OTP_DEFAULT_COUNTRY];
  const codes: string[] = [];
  for (const part of raw.split(",")) {
    const code = part.trim().toUpperCase();
    if (code === "") continue;
    if (!/^[A-Z]{2}$/.test(code)) {
      problems.push("OTP_ALLOWED_COUNTRIES must be two-letter country codes separated by commas (CO,MX)");
      return [OTP_DEFAULT_COUNTRY];
    }
    if (!isKnownCountry(code)) {
      // a typo here would silently shut a country out; better not to start
      problems.push(`OTP_ALLOWED_COUNTRIES names a country the phone library does not know: ${code}`);
      return [OTP_DEFAULT_COUNTRY];
    }
    if (!codes.includes(code)) codes.push(code);
  }
  if (codes.length === 0) return [OTP_DEFAULT_COUNTRY];
  return codes;
}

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

/**
 * `APP_SECRETS_JSON` (28-Dec, AWS): the whole application secret of Secrets Manager, injected
 * as one variable by the task definition. Its keys become environment variables for the API,
 * so a new optional key (a Twilio or Wompi key, a Wallet certificate) is added to the secret
 * and nowhere else. A variable set on its own wins over the blob, and the database URLs and
 * passwords are never taken from it: the task definition decides which role the API connects
 * as (`loyalty_api`, never the owner), and the blob holds both.
 */
const NEVER_FROM_SECRETS_JSON = new Set(["DATABASE_URL", "API_DATABASE_URL", "MIGRATION_DATABASE_URL", "DB_APP_PASSWORD", "DB_API_PASSWORD", "APP_SECRETS_JSON"]);

export function withSecretsJson(source: Source, problems: string[]): Source {
  const raw = read(source, "APP_SECRETS_JSON");
  if (raw === undefined) return source;
  let blob: unknown;
  try {
    blob = JSON.parse(raw);
  } catch {
    problems.push("APP_SECRETS_JSON is not valid JSON");
    return source;
  }
  if (blob === null || typeof blob !== "object" || Array.isArray(blob)) {
    problems.push("APP_SECRETS_JSON must be a JSON object of key: value");
    return source;
  }
  const merged: Record<string, string | undefined> = { ...source };
  for (const [key, value] of Object.entries(blob as Record<string, unknown>)) {
    if (NEVER_FROM_SECRETS_JSON.has(key)) continue;
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(key)) {
      problems.push(`APP_SECRETS_JSON has a key that is not a variable name: ${key.slice(0, 24)}`);
      continue;
    }
    if (typeof value !== "string") {
      problems.push(`APP_SECRETS_JSON: ${key} is not a string`);
      continue;
    }
    if (read(source, key) === undefined) merged[key] = value;
  }
  delete merged.APP_SECRETS_JSON;
  return merged;
}

export function loadEnv(rawSource: Source = process.env): Env {
  const problems: string[] = [];
  const source = withSecretsJson(rawSource, problems);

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
  if (rawSsl !== "disable" && rawSsl !== "verify-ca" && rawSsl !== "verify-full") {
    problems.push('DATABASE_SSL must be "disable", "verify-ca" or "verify-full"');
  }
  const databaseSsl: DatabaseSsl = rawSsl === "verify-full" || rawSsl === "verify-ca" ? rawSsl : "disable";
  if (isProduction && databaseSsl === "disable") {
    problems.push("DATABASE_SSL must be verify-full or verify-ca in production");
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
  if (databaseSsl !== "disable") {
    if (!databaseCaFile) problems.push("DATABASE_CA_FILE is missing (path of the database's CA bundle)");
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

  // The wallet's payment provider. Keys are checked for shape and environment, never printed.
  let payments: PaymentsConfig | null = null;
  const rawProvider = read(source, "PAYMENTS_PROVIDER");
  if (rawProvider === "sandbox") {
    if (isProduction) problems.push("PAYMENTS_PROVIDER=sandbox is for development only: it lets a member approve their own top-up");
    else payments = { provider: "sandbox" };
  } else if (rawProvider === "wompi") {
    const wompiEnv = read(source, "WOMPI_ENV") ?? "sandbox";
    if (wompiEnv !== "sandbox" && wompiEnv !== "production") problems.push('WOMPI_ENV must be "sandbox" or "production"');
    else if (isProduction && wompiEnv !== "production") problems.push("WOMPI_ENV must be production in production: Wompi's sandbox approves payments nobody made");
    const prefix = wompiEnv === "production" ? "prod" : "test";
    const key = (name: string, start: string): string => {
      const value = read(source, name);
      if (!value) {
        problems.push(`${name} is missing (PAYMENTS_PROVIDER=wompi)`);
        return "";
      }
      if (!/^[\x21-\x7e]{10,200}$/.test(value) || !value.startsWith(start)) problems.push(`${name} does not look like a Wompi ${wompiEnv} key (it starts with ${start})`);
      return value;
    };
    const wompi = {
      environment: (wompiEnv === "production" ? "production" : "sandbox") as "sandbox" | "production",
      publicKey: key("WOMPI_PUBLIC_KEY", `pub_${prefix}_`),
      privateKey: key("WOMPI_PRIVATE_KEY", `prv_${prefix}_`),
      eventsSecret: key("WOMPI_EVENTS_SECRET", `${prefix}_events_`),
      integritySecret: key("WOMPI_INTEGRITY_SECRET", `${prefix}_integrity_`),
    };
    payments = { provider: "wompi", wompi };
  } else if (rawProvider !== undefined) {
    problems.push('PAYMENTS_PROVIDER must be empty, "sandbox" or "wompi" (a new gateway is added in api/src/payments)');
  }

  // Schema 10, the card in Apple Wallet and Google Wallet. Shapes only, never printed, no network.
  const rawCardSecret = read(source, "WALLET_CARD_CODE_SECRET");
  let cardCodeKey: Buffer | null = null;
  if (rawCardSecret !== undefined) {
    if (rawCardSecret.length < MIN_SECRET_LENGTH) problems.push(`WALLET_CARD_CODE_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
    else if (isProduction && rawCardSecret.startsWith(DEV_ONLY_PREFIX)) problems.push("WALLET_CARD_CODE_SECRET still holds the local development value");
    else if (isProduction && [passwordPepper, cedulaHmacKey, counterTokenKey].some((key) => key.equals(Buffer.from(rawCardSecret, "utf8")))) {
      problems.push("WALLET_CARD_CODE_SECRET must differ from PASSWORD_PEPPER, CEDULA_HMAC_KEY and COUNTER_TOKEN_KEY");
    } else cardCodeKey = Buffer.from(rawCardSecret, "utf8");
  }
  /** PEM text, given as the text itself (`\n` escapes allowed, for one-line secrets) or as a file path. */
  const pem = (name: string, value: string): string => {
    let text = value;
    if (!value.startsWith("-----BEGIN")) {
      if (!existsSync(value)) {
        problems.push(`${name} must be PEM text or the path of a PEM file`);
        return "";
      }
      text = readFileSync(value, "utf8");
    }
    text = text.replace(/\\n/g, "\n").replace(/\r\n/g, "\n").trim();
    if (!/^-----BEGIN [A-Z0-9 ]+-----\n[\s\S]+\n-----END [A-Z0-9 ]+-----$/.test(text)) problems.push(`${name} does not look like PEM`);
    return `${text}\n`;
  };

  const appleNames = ["APPLE_TEAM_ID", "APPLE_PASS_TYPE_ID", "APPLE_PASS_CERT_PEM", "APPLE_PASS_KEY_PEM", "APPLE_WWDR_PEM"] as const;
  let apple: AppleWalletConfig | null = null;
  if (appleNames.some((name) => read(source, name) !== undefined)) {
    const missing = appleNames.filter((name) => read(source, name) === undefined);
    if (missing.length > 0) problems.push(`Apple Wallet needs ${appleNames.join(", ")} together; missing: ${missing.join(", ")}`);
    else {
      const teamId = read(source, "APPLE_TEAM_ID") ?? "";
      const passTypeId = read(source, "APPLE_PASS_TYPE_ID") ?? "";
      if (!/^[A-Z0-9]{10}$/.test(teamId)) problems.push("APPLE_TEAM_ID must be the ten-character Team ID");
      if (!/^pass\.[A-Za-z0-9][A-Za-z0-9.-]{1,120}$/.test(passTypeId)) problems.push("APPLE_PASS_TYPE_ID must look like pass.co.libertariocoffee.brujula");
      if (!cardCodeKey) problems.push("Apple Wallet needs WALLET_CARD_CODE_SECRET (the card code and the pass tokens)");
      apple = {
        teamId,
        passTypeId,
        certPem: pem("APPLE_PASS_CERT_PEM", read(source, "APPLE_PASS_CERT_PEM") ?? ""),
        keyPem: pem("APPLE_PASS_KEY_PEM", read(source, "APPLE_PASS_KEY_PEM") ?? ""),
        keyPassphrase: read(source, "APPLE_PASS_KEY_PASSPHRASE") ?? null,
        wwdrPem: pem("APPLE_WWDR_PEM", read(source, "APPLE_WWDR_PEM") ?? ""),
      };
    }
  }
  const appleModelDir = path.resolve(read(source, "APPLE_PASS_MODEL_DIR") ?? "./src/passes/apple-model");
  if (apple && !existsSync(path.join(appleModelDir, "pass.json"))) problems.push(`APPLE_PASS_MODEL_DIR has no pass.json: ${appleModelDir}`);
  const stripsDir = path.resolve(read(source, "WALLET_STRIPS_DIR") ?? "./src/passes/strips");

  let google: GoogleWalletConfig | null = null;
  const rawIssuer = read(source, "GOOGLE_WALLET_ISSUER_ID");
  const rawServiceAccount = read(source, "GOOGLE_WALLET_SA_KEY_JSON");
  if (rawIssuer !== undefined || rawServiceAccount !== undefined) {
    if (rawIssuer === undefined || rawServiceAccount === undefined) problems.push("Google Wallet needs GOOGLE_WALLET_ISSUER_ID and GOOGLE_WALLET_SA_KEY_JSON together");
    else {
      if (!/^\d{5,25}$/.test(rawIssuer)) problems.push("GOOGLE_WALLET_ISSUER_ID must be the issuer's digits");
      if (!cardCodeKey) problems.push("Google Wallet needs WALLET_CARD_CODE_SECRET (the card code)");
      let json = rawServiceAccount;
      if (!json.startsWith("{") && existsSync(json)) json = readFileSync(json, "utf8");
      try {
        const key = JSON.parse(json) as { client_email?: unknown; private_key?: unknown };
        if (typeof key.client_email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(key.client_email) || typeof key.private_key !== "string") {
          problems.push("GOOGLE_WALLET_SA_KEY_JSON must be a service account key (client_email, private_key)");
        } else {
          google = { issuerId: rawIssuer, serviceAccountEmail: key.client_email, privateKeyPem: pem("GOOGLE_WALLET_SA_KEY_JSON private_key", key.private_key) };
        }
      } catch {
        problems.push("GOOGLE_WALLET_SA_KEY_JSON must be the JSON of the service account key, or the path of that file");
      }
    }
  }

  // Schema 11, the identity provider. Values are checked for shape only, never printed, no network.
  let identity: IdentityConfig | null = null;
  const rawIdentity = read(source, "IDENTITY_PROVIDER");
  if (rawIdentity === "sandbox") {
    if (isProduction) problems.push("IDENTITY_PROVIDER=sandbox is for development only: it lets a member verify their own identity");
    else identity = { provider: "sandbox" };
  } else if (rawIdentity === "didit") {
    const value = (name: string, pattern: RegExp, shape: string): string => {
      const found = read(source, name);
      if (!found) {
        problems.push(`${name} is missing (IDENTITY_PROVIDER=didit)`);
        return "";
      }
      if (!pattern.test(found)) problems.push(`${name} does not look like ${shape}`);
      else if (isProduction && found.startsWith(DEV_ONLY_PREFIX)) problems.push(`${name} still holds a local development value`);
      return found;
    };
    const apiKey = value("DIDIT_API_KEY", /^[\x21-\x7e]{16,300}$/, "a Didit API key");
    const webhookSecret = value("DIDIT_WEBHOOK_SECRET", /^[\x21-\x7e]{16,300}$/, "a Didit webhook secret");
    const workflowId = value("DIDIT_WORKFLOW_ID", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "a workflow id (a UUID from Didit's console)");
    const rawBase = read(source, "DIDIT_BASE_URL") ?? "https://verification.didit.me";
    const base = originOf(rawBase);
    if (!base) problems.push("DIDIT_BASE_URL must be an http(s) origin");
    else if (isProduction && !base.startsWith("https://")) problems.push("DIDIT_BASE_URL must be https in production");
    identity = { provider: "didit", didit: { apiKey, webhookSecret, workflowId, baseUrl: base ?? "" } };
  } else if (rawIdentity !== undefined) {
    problems.push('IDENTITY_PROVIDER must be empty, "sandbox" or "didit" (a new provider is added in api/src/identity)');
  }

  // Schema 15, push notifications. The access token is checked for shape only, never printed.
  let push: PushConfig | null = null;
  const rawPush = read(source, "PUSH_PROVIDER");
  const rawExpoToken = read(source, "EXPO_ACCESS_TOKEN");
  if (rawPush === "log") {
    if (isProduction) problems.push("PUSH_PROVIDER=log is for development only: it sends nothing to the phones");
    else push = { provider: "log" };
  } else if (rawPush === "expo") {
    let accessToken: string | null = null;
    if (rawExpoToken !== undefined) {
      if (!/^[\x21-\x7e]{20,300}$/.test(rawExpoToken)) problems.push("EXPO_ACCESS_TOKEN does not look like an Expo access token (leave it empty to send without one)");
      else if (isProduction && rawExpoToken.startsWith(DEV_ONLY_PREFIX)) problems.push("EXPO_ACCESS_TOKEN still holds a local development value");
      else accessToken = rawExpoToken;
    }
    push = { provider: "expo", expo: { accessToken } };
  } else if (rawPush !== undefined) {
    problems.push('PUSH_PROVIDER must be empty, "log" or "expo" (a new provider is added in api/src/push)');
  }
  if (rawExpoToken !== undefined && rawPush !== "expo") problems.push("EXPO_ACCESS_TOKEN is set but PUSH_PROVIDER is not expo");

  // 21-Dec / 29-Dec, the sender of sign-in codes (Twilio Verify).
  let loginCodes: LoginCodesConfig | null = null;
  const rawLoginCodes = read(source, "LOGIN_CODE_PROVIDER");
  const rawLoginChannel = read(source, "LOGIN_CODE_CHANNEL");
  if (rawLoginCodes === "log") {
    if (isProduction) problems.push("LOGIN_CODE_PROVIDER=log is for development only: it writes the code to the console and sends nothing");
    else loginCodes = { provider: "log" };
  } else if (rawLoginCodes === "twilio") {
    const channel = rawLoginChannel ?? "sms";
    if (channel !== "sms" && channel !== "whatsapp") problems.push('LOGIN_CODE_CHANNEL must be empty (sms), "sms" or "whatsapp"');
    const verify = readTwilioVerify(source, problems);
    if (verify) loginCodes = { provider: "twilio", channel: channel === "whatsapp" ? "whatsapp" : "sms", verify };
  } else if (rawLoginCodes !== undefined) {
    problems.push('LOGIN_CODE_PROVIDER must be empty, "log" or "twilio" (another sender is added in api/src/otp)');
  }
  if (rawLoginCodes !== "twilio") {
    if (rawLoginChannel !== undefined) problems.push("LOGIN_CODE_CHANNEL is set but LOGIN_CODE_PROVIDER is not twilio");
    const stray = TWILIO_NAMES.filter((name) => read(source, name) !== undefined);
    if (stray.length > 0) problems.push(`${stray.join(", ")} ${stray.length === 1 ? "is" : "are"} set but LOGIN_CODE_PROVIDER is not twilio`);
  }

  // 29-Dec, the rest of the door by phone.
  const turnstileSecret = read(source, "TURNSTILE_SECRET_KEY");
  const turnstileSite = read(source, "TURNSTILE_SITE_KEY");
  let turnstile: OtpSettings["turnstile"] = null;
  if (turnstileSecret !== undefined || turnstileSite !== undefined) {
    if (turnstileSecret === undefined || turnstileSite === undefined) problems.push("TURNSTILE_SECRET_KEY and TURNSTILE_SITE_KEY go together");
    else if (!/^[0-9A-Za-z_-]{20,128}$/.test(turnstileSecret) || !/^[0-9A-Za-z_-]{10,128}$/.test(turnstileSite)) problems.push("TURNSTILE_SECRET_KEY / TURNSTILE_SITE_KEY do not look like Turnstile keys");
    else if (isProduction && turnstileSecret.startsWith(DEV_ONLY_PREFIX)) problems.push("TURNSTILE_SECRET_KEY still holds a local development value");
    else turnstile = { secretKey: turnstileSecret, siteKey: turnstileSite };
  }
  const rawEmailDoor = read(source, "LOGIN_CODE_EMAIL");
  if (rawEmailDoor !== undefined && rawEmailDoor !== "on" && rawEmailDoor !== "off") problems.push('LOGIN_CODE_EMAIL must be empty, "on" or "off"');
  const otp: OtpSettings = {
    allowedCountries: readCountries(source, problems),
    dailyLimit: integer("OTP_DAILY_LIMIT", OTP_DAILY_LIMIT_DEFAULT, 1, 1_000_000),
    turnstile,
    emailDoor: rawEmailDoor === "on",
  };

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
    payments,
    walletPasses: { cardCodeKey, apple, google, appleModelDir, stripsDir },
    identity,
    push,
    loginCodes,
    otp,
  };

  if (!["fatal", "error", "warn", "info", "debug", "trace", "silent"].includes(env.logLevel)) {
    problems.push("LOG_LEVEL must be one of fatal, error, warn, info, debug, trace, silent");
  }

  if (problems.length > 0) throw new EnvError(problems);
  return env;
}
