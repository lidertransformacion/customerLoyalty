import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import pg from "pg";

import { loadEnv, splitDatabaseUrl, type Env } from "../env";
import { sslConfig } from "./client";

/**
 * Forward-only migrations: `migrations/NNNN_name.sql`, applied in order, each in its own
 * transaction, recorded in `schema_migrations` with a checksum.
 *
 * - An advisory lock makes two runners (two deploys, two test workers) take turns.
 * - A file that already ran and was edited afterwards stops the run: history is not rewritten.
 * - There is no "down". Undoing a change is a new migration; undoing data is a point-in-time restore.
 *
 * `npm run migrate` locally; on AWS the deploy script runs `node dist/migrate.cjs` as a one-off
 * task before the service is updated and reads its exit code.
 */

/** The highest migration this build of the API was written against. `/api/health/ready` checks it. */
export const EXPECTED_SCHEMA_VERSION = 11;

/** Any constant works; it only has to be the same for every runner of this application. */
const ADVISORY_LOCK_KEY = 5_407_112_026;

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export type MigrationFile = { version: number; name: string; file: string; sql: string; checksum: string };

export type MigrationResult = { applied: number[]; current: number };

export function readMigrations(dir: string): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const migrations = files.map((file) => {
    const match = FILE_PATTERN.exec(file);
    if (!match) throw new Error(`Migration file name must be NNNN_name.sql: ${file}`);
    const sql = readFileSync(path.join(dir, file), "utf8");
    return {
      version: Number(match[1]),
      name: match[2] ?? "",
      file,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  });
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(`Migrations must be numbered 0001, 0002, … without gaps; found ${migration.file} at position ${index + 1}`);
    }
  });
  return migrations;
}

export type MigrateOptions = {
  connectionString: string;
  ssl?: pg.ClientConfig["ssl"];
  dir: string;
  log?: (message: string) => void;
};

export async function migrate(options: MigrateOptions): Promise<MigrationResult> {
  const log = options.log ?? (() => undefined);
  const migrations = readMigrations(options.dir);
  const client = new pg.Client({
    connectionString: splitDatabaseUrl(options.connectionString).url,
    ssl: options.ssl ?? false,
    application_name: "loyalty-migrate",
    // a database that does not answer must fail the deploy, not hang its one-off task
    connectionTimeoutMillis: 10_000,
  });
  await client.connect();
  const applied: number[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     integer PRIMARY KEY,
        name        text NOT NULL,
        checksum    text NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);
    const done = await client.query<{ version: number; checksum: string; name: string }>(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    );
    const known = new Map(done.rows.map((row) => [row.version, row]));

    for (const row of done.rows) {
      const file = migrations.find((migration) => migration.version === row.version);
      if (!file) {
        throw new Error(`The database is at migration ${row.version} (${row.name}) but this build does not have that file`);
      }
      if (file.checksum !== row.checksum) {
        throw new Error(`${file.file} was edited after it was applied. Migrations only move forward: write a new one.`);
      }
    }

    for (const migration of migrations) {
      if (known.has(migration.version)) continue;
      log(`applying ${migration.file}`);
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
          migration.version,
          migration.name,
          migration.checksum,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${migration.file} failed and was rolled back: ${(error as Error).message}`, { cause: error });
      }
      applied.push(migration.version);
    }

    const current = migrations.at(-1)?.version ?? 0;
    log(applied.length > 0 ? `schema is now at ${current}` : `schema already at ${current}, nothing to do`);
    return { applied, current };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]).catch(() => undefined);
    await client.end();
  }
}

/** Runs as `MIGRATION_DATABASE_URL` (the owner of the tables), else `DATABASE_URL`. */
export function migrateWithEnv(env: Env, log?: (message: string) => void): Promise<MigrationResult> {
  return migrate({
    connectionString: env.migrationDatabaseUrl,
    ssl: sslConfig(env),
    dir: env.migrationsDir,
    ...(log ? { log } : {}),
  });
}

/** Run as a script: `tsx src/db/migrate.ts` or `node dist/migrate.cjs`. The exit code is the result. */
const invokedDirectly = /[\\/]migrate\.(ts|cjs|js)$/.test(process.argv[1] ?? "");
if (invokedDirectly) {
  (async () => {
    const env = loadEnv();
    await migrateWithEnv(env, (message) => console.log(`[migrate] ${message}`));
  })().catch((error: unknown) => {
    console.error(`[migrate] ${(error as Error).message}`);
    process.exit(1);
  });
}
