#!/usr/bin/env node
// Builds the next value of the application secret from the current one.
//
//   <current secret JSON on stdin> | node merge-secret.mjs <output file>
//
// THE RULE THIS FILE EXISTS FOR: a key that already has a value is never
// replaced. CEDULA_HMAC_KEY and PASSWORD_PEPPER are what every stored cedula
// fingerprint and password hash was computed with; a new value would lock
// every member out for good. Running this twice must change nothing.
//
// Prints key NAMES and what happened to them on stderr, and "changed" or
// "unchanged" on stdout. Never prints a value.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// Random keys the API reads from its environment. 32 random bytes as 64 hex
// characters: long enough for any length check, valid as text, hex or base64.
// A new key also needs a line under Secrets in cfn/20-service.yaml.
// WALLET_CARD_CODE_SECRET (schema 10) signs the code printed in the Wallet card; it reaches the
// API through APP_SECRETS_JSON (the whole secret as one variable), like every optional key.
const RANDOM_KEYS = ["SESSION_SECRET", "CEDULA_HMAC_KEY", "PASSWORD_PEPPER", "COUNTER_TOKEN_KEY", "WALLET_CARD_CODE_SECRET"];

const out = process.argv[2];
if (!out) {
  console.error("usage: merge-secret.mjs <output file>");
  process.exit(2);
}
const env = (name) => {
  const v = process.env[name];
  if (!v) {
    console.error(`merge-secret: missing environment variable ${name}`);
    process.exit(2);
  }
  return v;
};
const host = env("DB_HOST");
const port = env("DB_PORT");
const database = env("DB_NAME");
const role = env("DB_ROLE");
// schema 3: the login the service connects as (a member of loyalty_service)
const apiRole = process.env.DB_API_ROLE || "loyalty_api";
if (!/^[a-z][a-z0-9_]{0,62}$/.test(apiRole)) {
  console.error("merge-secret: DB_API_ROLE is not a role name");
  process.exit(2);
}
const caPath = env("RDS_CA_PATH");
// The API creates this first admin at boot while no admin exists. The name is
// not secret; it lives next to its password so the task reads both the same way.
const adminUser = process.env.BOOTSTRAP_ADMIN_USERNAME || "admin";
if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(adminUser)) {
  console.error("merge-secret: BOOTSTRAP_ADMIN_USERNAME must be 3 to 32 of a-z 0-9 . _ -");
  process.exit(2);
}
// Only an explicit request may point DATABASE_URL somewhere else (a restore).
const rewriteUrl = process.env.REWRITE_DATABASE_URL === "1";

let current;
try {
  current = JSON.parse(readFileSync(0, "utf8").trim() || "{}");
} catch {
  // Refusing is the safe answer: treating an unreadable secret as empty
  // would generate new keys on top of real ones.
  console.error("merge-secret: the current secret is not valid JSON; refusing to touch it");
  process.exit(1);
}
if (current === null || typeof current !== "object" || Array.isArray(current)) {
  console.error("merge-secret: the current secret is not a JSON object; refusing to touch it");
  process.exit(1);
}

const next = { ...current };
let changed = false;
const report = (what, key) => console.error(`    ${what.padEnd(10)} ${key}`);

const ensure = (key, make, minLength = 16) => {
  const value = current[key];
  if (value === undefined) {
    next[key] = make();
    changed = true;
    report("creada", key);
  } else if (typeof value !== "string" || value.length < minLength) {
    console.error(`merge-secret: ${key} exists but is not a usable string; refusing to replace it. Fix it by hand.`);
    process.exit(1);
  } else {
    report("conservada", key);
  }
};

for (const key of RANDOM_KEYS) ensure(key, () => randomBytes(32).toString("hex"));
// Hex only, so it needs no escaping inside a URL or a SQL literal.
ensure("DB_APP_PASSWORD", () => randomBytes(24).toString("hex"));
ensure("DB_API_PASSWORD", () => randomBytes(24).toString("hex"));
ensure("BOOTSTRAP_ADMIN_USERNAME", () => adminUser, 3);
// 24 hex characters: easy to paste or type once, replaced at first sign-in.
ensure("BOOTSTRAP_ADMIN_PASSWORD", () => randomBytes(12).toString("hex"));

// Schema 6, OPTIONAL: the Anthropic key of the AI layer. Never generated: it
// comes from the Anthropic console. The key must exist in the secret (ECS does
// not start a task whose secret key is missing), so it is added EMPTY, which
// the API reads as "no AI layer, rules only". To set it, run this script with
// ANTHROPIC_API_KEY in its environment: an empty or missing value is filled,
// an existing value is never replaced (to rotate it, edit the secret by hand).
const anthropicKey = (process.env.ANTHROPIC_API_KEY ?? "").trim();
if (anthropicKey && !/^[\x21-\x7e]{20,300}$/.test(anthropicKey)) {
  console.error("merge-secret: ANTHROPIC_API_KEY does not look like an API key");
  process.exit(2);
}
if (current.ANTHROPIC_API_KEY === undefined) {
  next.ANTHROPIC_API_KEY = anthropicKey;
  changed = true;
  report("creada", anthropicKey ? "ANTHROPIC_API_KEY" : "ANTHROPIC_API_KEY (vacía: la API funciona solo con reglas)");
} else if (typeof current.ANTHROPIC_API_KEY !== "string") {
  console.error("merge-secret: ANTHROPIC_API_KEY exists but is not a string; refusing to replace it. Fix it by hand.");
  process.exit(1);
} else if (current.ANTHROPIC_API_KEY === "" && anthropicKey) {
  next.ANTHROPIC_API_KEY = anthropicKey;
  changed = true;
  report("puesta", "ANTHROPIC_API_KEY");
} else {
  report("conservada", current.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "ANTHROPIC_API_KEY (vacía)");
}

// sslmode=verify-full with sslrootcert makes node-postgres load the RDS
// bundle and verify the server certificate and host name on its own.
// DATABASE_URL: the owner (migrations). API_DATABASE_URL: the service (schema 3).
const urls = [
  ["DATABASE_URL", `postgres://${role}:${next.DB_APP_PASSWORD}@${host}:${port}/${database}?sslmode=verify-full&sslrootcert=${caPath}`],
  ["API_DATABASE_URL", `postgres://${apiRole}:${next.DB_API_PASSWORD}@${host}:${port}/${database}?sslmode=verify-full&sslrootcert=${caPath}`],
];
for (const [key, url] of urls) {
  if (current[key] === undefined) {
    next[key] = url;
    changed = true;
    report("creada", key);
  } else if (current[key] === url) {
    report("conservada", key);
  } else if (rewriteUrl) {
    next[key] = url;
    changed = true;
    report("reescrita", key);
  } else {
    report("conservada", `${key} (distinta de la calculada; usa REWRITE_DATABASE_URL=1 para cambiarla)`);
  }
}

const MANAGED = [...RANDOM_KEYS, "DB_APP_PASSWORD", "DB_API_PASSWORD", "DATABASE_URL", "API_DATABASE_URL", "BOOTSTRAP_ADMIN_USERNAME", "BOOTSTRAP_ADMIN_PASSWORD", "ANTHROPIC_API_KEY"];
for (const key of Object.keys(current)) {
  if (!MANAGED.includes(key)) report("conservada", `${key} (no la administra este script; llega a la API por APP_SECRETS_JSON)`);
}

if (changed) writeFileSync(out, JSON.stringify(next), { mode: 0o600 });
console.log(changed ? "changed" : "unchanged");
