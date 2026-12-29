/**
 * One-time setup of the MVP database (Railway Postgres) and of the Worker's secrets.
 * Safe to run again: it never replaces a key or a password that already exists.
 *
 *   cd cloudflare && npm run bootstrap
 *
 * Input: ~/.config/brujula-mvp/railway-admin.url, one line, Railway's `DATABASE_PUBLIC_URL` of the
 * Postgres service (user `postgres`, through the TCP proxy). It stays on this Mac.
 *
 * TLS: Railway's proxy presents a certificate made by the database itself, for `localhost`, so
 * the name can never match. The first run pins the CA the server presents (trust on first use:
 * run it from a network you trust) in ~/.config/brujula-mvp/db-ca.crt and cloudflare/build/db-ca.crt;
 * every connection, here and in the API (DATABASE_SSL=verify-ca), must then chain to it.
 *
 * What it does:
 *   1. Creates the database `brujula` (owned by `postgres`).
 *   2. Creates the group `loyalty_service` and the API's login `loyalty_api` in it.
 *   3. Runs api/migrations as the owner, with the same runner as AWS.
 *   4. Keeps the keys in ~/.config/brujula-mvp/secrets.env (mode 600): the three application
 *      keys, the card code key, the first admin and the database URLs. Copy that file to your
 *      password manager: without PASSWORD_PEPPER and CEDULA_HMAC_KEY nobody can sign in again.
 *   5. Sends them to the Worker with `wrangler secret bulk` (nothing is printed).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { connect as netConnect } from "node:net";
import { connect as tlsConnect, type PeerCertificate } from "node:tls";
import { fileURLToPath } from "node:url";

import { migrate } from "../api/src/db/migrate";

const here = path.dirname(fileURLToPath(import.meta.url));
const requireFromApi = createRequire(path.join(here, "../api/package.json"));
const pg = requireFromApi("pg") as typeof import("pg");

const CONFIG_DIR = path.join(homedir(), ".config", "brujula-mvp");
const ADMIN_URL_FILE = path.join(CONFIG_DIR, "railway-admin.url");
const SECRETS_FILE = path.join(CONFIG_DIR, "secrets.env");

/** Keys the API reads when present (api/.env.example); the Worker passes them on (src/index.ts, PASSED). */
const OPTIONAL_SECRETS = [
  "ANTHROPIC_API_KEY",
  "LOGIN_CODE_PROVIDER",
  "LOGIN_CODE_CHANNEL",
  "LOGIN_CODE_EMAIL",
  "TWILIO_VERIFY_SERVICE_SID",
  "TWILIO_API_KEY_SID",
  "TWILIO_API_KEY_SECRET",
  "OTP_ALLOWED_COUNTRIES",
  "OTP_DAILY_LIMIT",
  "TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
] as const;
const PINNED_CA = path.join(CONFIG_DIR, "db-ca.crt");
const CA_FILE = path.join(here, "build", "db-ca.crt");
const DB_NAME = "brujula";

function step(message: string): void {
  console.log(`\n▸ ${message}`);
}

function key(): string {
  return randomBytes(48).toString("base64url");
}

function readSecrets(): Record<string, string> {
  if (!existsSync(SECRETS_FILE)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(SECRETS_FILE, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0 && !line.startsWith("#")) out[line.slice(0, at)] = line.slice(at + 1);
  }
  return out;
}

function writeSecrets(values: Record<string, string>): void {
  const body = [
    "# Brújula MVP (Cloudflare). Keys of the API: copy this file to your password manager.",
    "# Never commit it, never paste it in a chat.",
    ...Object.entries(values).map(([name, value]) => `${name}=${value}`),
    "",
  ].join("\n");
  writeFileSync(SECRETS_FILE, body, { mode: 0o600 });
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  parsed.search = "";
  return parsed.toString();
}

/**
 * The CA at the top of the chain the server presents, as PEM. Postgres starts TLS after an
 * SSLRequest message; the chain is read without trusting it, only to pin its root.
 */
function fetchServerCa(host: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host, port });
    socket.setTimeout(15_000, () => socket.destroy(new Error(`no answer from ${host}:${port}`)));
    socket.once("error", reject);
    socket.once("connect", () => {
      const request = Buffer.alloc(8);
      request.writeInt32BE(8, 0);
      request.writeInt32BE(80877103, 4); // SSLRequest
      socket.write(request);
    });
    socket.once("data", (answer) => {
      if (answer[0] !== 0x53) return reject(new Error("the server does not offer TLS"));
      const secure = tlsConnect({ socket, servername: host, rejectUnauthorized: false }, () => {
        let cert = secure.getPeerCertificate(true) as PeerCertificate & { issuerCertificate?: PeerCertificate };
        while (cert.issuerCertificate && cert.issuerCertificate !== cert && cert.issuerCertificate.fingerprint256 !== cert.fingerprint256) {
          cert = cert.issuerCertificate as typeof cert;
        }
        secure.destroy();
        const selfSigned = JSON.stringify(cert.subject) === JSON.stringify(cert.issuer);
        if (!selfSigned) {
          return reject(new Error("the server does not send its root CA: pin it by hand (README, «Certificado»)"));
        }
        const pem = `-----BEGIN CERTIFICATE-----\n${cert.raw.toString("base64").replace(/(.{64})/g, "$1\n").replace(/\n$/, "")}\n-----END CERTIFICATE-----\n`;
        console.log(`  CA: ${JSON.stringify(cert.subject)}; huella SHA-256 ${cert.fingerprint256}`);
        resolve(pem);
      });
      secure.once("error", reject);
    });
  });
}

async function main(): Promise<void> {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  if (!existsSync(ADMIN_URL_FILE)) {
    throw new Error(`Missing ${ADMIN_URL_FILE}: paste there Railway's DATABASE_PUBLIC_URL (README, step 2).`);
  }
  const adminUrl = readFileSync(ADMIN_URL_FILE, "utf8").trim();
  if (!/^postgres(ql)?:\/\//.test(adminUrl)) throw new Error(`${ADMIN_URL_FILE} must hold a postgres:// URL`);
  const admin = new URL(adminUrl);

  step("Certificado de la base");
  if (!existsSync(PINNED_CA)) {
    const ca = await fetchServerCa(admin.hostname, Number(admin.port || 5432));
    writeFileSync(PINNED_CA, ca, { mode: 0o600 });
    console.log(`  fijado por primera vez: ${PINNED_CA}`);
  } else console.log(`  ya fijado: ${PINNED_CA}`);
  mkdirSync(path.dirname(CA_FILE), { recursive: true });
  writeFileSync(CA_FILE, readFileSync(PINNED_CA));
  // verify-ca, as the API does it: the chain must end in the pinned CA; the name is not checked.
  const ssl = { ca: readFileSync(CA_FILE, "utf8"), rejectUnauthorized: true, checkServerIdentity: () => undefined };

  const secrets = readSecrets();
  const fill = (name: string, make: () => string) => {
    if (!secrets[name]) secrets[name] = make();
  };
  fill("PASSWORD_PEPPER", key);
  fill("CEDULA_HMAC_KEY", key);
  fill("COUNTER_TOKEN_KEY", key);
  fill("WALLET_CARD_CODE_SECRET", key);
  fill("BOOTSTRAP_ADMIN_USERNAME", () => "admin");
  fill("BOOTSTRAP_ADMIN_PASSWORD", () => randomBytes(15).toString("base64url"));
  fill("DB_API_PASSWORD", () => randomBytes(24).toString("hex"));
  writeSecrets(secrets);

  step("Base de datos");
  let created = false;
  const root = new pg.Client({ connectionString: withDatabase(admin.toString(), "postgres"), ssl, connectionTimeoutMillis: 15_000 });
  await root.connect();
  try {
    const exists = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [DB_NAME]);
    created = exists.rowCount === 0;
    if (created) {
      await root.query(`CREATE DATABASE ${DB_NAME}`);
      console.log(`  creada: ${DB_NAME}`);
    } else console.log(`  ya existía: ${DB_NAME}`);

    step("Roles");
    const roles = await root.query<{ rolname: string }>("SELECT rolname FROM pg_roles WHERE rolname IN ('loyalty_service', 'loyalty_api')");
    const have = new Set(roles.rows.map((row) => row.rolname));
    if (!have.has("loyalty_service")) await root.query("CREATE ROLE loyalty_service NOLOGIN");
    const password = secrets.DB_API_PASSWORD ?? "";
    if (!/^[0-9a-f]{48}$/.test(password)) throw new Error("DB_API_PASSWORD in secrets.env is not the 48 hex characters this script makes");
    // hex only, so it can be written inline (CREATE ROLE takes no parameters)
    if (!have.has("loyalty_api")) await root.query(`CREATE ROLE loyalty_api LOGIN PASSWORD '${password}'`);
    else await root.query(`ALTER ROLE loyalty_api WITH LOGIN PASSWORD '${password}'`);
    await root.query("GRANT loyalty_service TO loyalty_api");
    console.log("  loyalty_service (grupo) y loyalty_api (la API) listos");
  } finally {
    await root.end();
  }

  const ownerUrl = withDatabase(admin.toString(), DB_NAME);
  const apiUrl = new URL(ownerUrl);
  apiUrl.username = "loyalty_api";
  apiUrl.password = secrets.DB_API_PASSWORD ?? "";

  step("Migraciones (como dueño)");
  const result = await migrate({
    connectionString: ownerUrl,
    ssl,
    dir: path.join(here, "../api/migrations"),
    log: (message) => console.log(`  ${message}`),
  });
  console.log(`  esquema ${result.current}; aplicadas ahora: ${result.applied.length === 0 ? "ninguna" : result.applied.join(", ")}`);

  step("Arranque del MVP");
  const owner = new pg.Client({ connectionString: ownerUrl, ssl, connectionTimeoutMillis: 15_000 });
  await owner.connect();
  try {
    // Without a published policy nobody can sign up (the app waits for it). Only when none exists.
    const policy = await owner.query(
      `INSERT INTO policies (version, data_policy_url, terms_url, effective_from)
       SELECT 'mvp-2026-12-02', 'https://libertariocoffee.com/policies/privacy-policy', 'https://libertariocoffee.com/policies/terms-of-service', now()
       WHERE NOT EXISTS (SELECT 1 FROM policies)`,
    );
    console.log(policy.rowCount ? "  política de datos publicada (mvp-2026-12-02)" : "  ya había política de datos");
    // Open sign-up for the tests: only on a database created by this run, so a later run never
    // undoes what an admin chose.
    if (created) {
      await owner.query("UPDATE feature_flags SET enabled = false WHERE key = 'invite_required'");
      console.log("  registro sin código de invitación");
    }
  } finally {
    await owner.end();
  }

  step("La API entra como loyalty_api");
  const probe = new pg.Client({ connectionString: apiUrl.toString(), ssl, connectionTimeoutMillis: 15_000 });
  await probe.connect();
  const who = await probe.query<{ current_user: string; members: number }>(
    "SELECT current_user, (SELECT count(*)::int FROM stores) AS members",
  );
  await probe.end();
  console.log(`  ok: ${who.rows[0]?.current_user}, ${who.rows[0]?.members} sedes visibles`);

  secrets.DATABASE_URL = apiUrl.toString();
  secrets.MIGRATION_DATABASE_URL = ownerUrl;
  writeSecrets(secrets);

  step("Secretos del Worker (wrangler secret bulk)");
  const forWorker = Object.fromEntries(
    ["DATABASE_URL", "PASSWORD_PEPPER", "CEDULA_HMAC_KEY", "COUNTER_TOKEN_KEY", "WALLET_CARD_CODE_SECRET", "BOOTSTRAP_ADMIN_USERNAME", "BOOTSTRAP_ADMIN_PASSWORD"].map(
      (name) => [name, secrets[name] ?? ""],
    ),
  );
  // Optional keys, sent only when secrets.env has them (ANTHROPIC_API_KEY, LOGIN_CODE_*, TWILIO_*, OTP_*, TURNSTILE_*):
  // an empty line in the file leaves the Worker's secret as it is.
  for (const name of OPTIONAL_SECRETS) if (secrets[name]) forWorker[name] = secrets[name];
  const work = mkdtempSync(path.join(tmpdir(), "brujula-secrets-"));
  const file = path.join(work, "secrets.json");
  try {
    writeFileSync(file, JSON.stringify(forWorker), { mode: 0o600 });
    execFileSync("npx", ["wrangler", "secret", "bulk", file], { cwd: here, stdio: ["ignore", "ignore", "inherit"] });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`  enviados: ${Object.keys(forWorker).join(", ")}`);

  step("Listo");
  console.log(`  Llaves guardadas en ${SECRETS_FILE}: cópialas a tu gestor de contraseñas.`);
  console.log("  El primer admin es BOOTSTRAP_ADMIN_USERNAME / BOOTSTRAP_ADMIN_PASSWORD de ese archivo; pide cambiar la clave al entrar.");
}

main().catch((error: unknown) => {
  console.error(`\n✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
