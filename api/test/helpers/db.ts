import { randomBytes } from "node:crypto";

import pg from "pg";

import { createDb, type DbHandle } from "../../src/db/client";
import { migrate } from "../../src/db/migrate";
import { ADMIN_DATABASE_URL, TEST_SOURCE } from "./env";

/**
 * One database per test file: created empty, built by running the real migrations, dropped at
 * the end. Tests never share rows, so files can run in parallel and in any order, and the
 * append-only triggers never get in the way of a clean-up (there is none: the database goes).
 *
 * The migrations run as the owner (the Compose superuser); the app and the factories run as
 * `loyalty_api_test`, a member of `loyalty_service` (migration 0003), exactly as the service runs
 * in production (30-Nov review, S6). A grant the app needs and 0003 forgot fails the test that
 * needs it. Tests about the schema itself ask for `role: "owner"`.
 */

export const TEST_DB_PREFIX = "loyalty_test_";

/** The login the app uses in tests: a member of `loyalty_service`, made once by `ensureTestServiceRole`. */
export const SERVICE_TEST_ROLE = "loyalty_api_test";
const SERVICE_TEST_PASSWORD = "loyalty-api-test-only";

export type TestDatabase = DbHandle & {
  name: string;
  /** The owner's URL: what the migrations and the raw clients of the lock tests use. */
  url: string;
  /** The URL `db` is connected with (the service role, or the owner for `role: "owner"`). */
  serviceUrl: string;
  /** Closes the pool and drops the database. */
  drop: () => Promise<void>;
};

function asRole(url: string, user: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = user;
  parsed.password = password;
  return parsed.toString();
}

/**
 * The group of 0003 and the test login, once per database server. Roles belong to the server, not
 * to a database, and several runs share one server: each step tolerates the other run's.
 */
export async function ensureTestServiceRole(): Promise<void> {
  await admin(async (client) => {
    for (const statement of [
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loyalty_service') THEN CREATE ROLE loyalty_service NOLOGIN; END IF; " +
        "EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$",
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${SERVICE_TEST_ROLE}') THEN CREATE ROLE ${SERVICE_TEST_ROLE} LOGIN PASSWORD '${SERVICE_TEST_PASSWORD}'; END IF; ` +
        "EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$",
      `GRANT loyalty_service TO ${SERVICE_TEST_ROLE}`,
    ]) {
      await client.query(statement);
    }
  });
}

function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

async function admin<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: withDatabase(ADMIN_DATABASE_URL, "postgres") });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach the test database at ${new URL(ADMIN_DATABASE_URL).host}. ` +
        "Start it with `docker compose up -d db` at the repository root, or set TEST_DATABASE_URL.",
      { cause: error },
    );
  }
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Since 0014 every house is a pilot store. The tests still start with every house out of the pilot
 * (as 0001 left them) and open the one each test uses (`markPilotStore`), so the refusal for a
 * house out of the pilot stays tested. `storesAsMigrated: true` keeps the stores as the
 * migrations leave them (the schema tests).
 */
export async function createTestDatabase(
  options: { migrated?: boolean; role?: "service" | "owner"; storesAsMigrated?: boolean } = {},
): Promise<TestDatabase> {
  const name = `${TEST_DB_PREFIX}${process.pid}_${randomBytes(4).toString("hex")}`;
  await admin((client) => client.query(`CREATE DATABASE ${name}`));
  const url = withDatabase(ADMIN_DATABASE_URL, name);
  const migrated = options.migrated !== false;
  if (migrated) {
    await migrate({ connectionString: url, dir: TEST_SOURCE.MIGRATIONS_DIR ?? "migrations" });
    if (!options.storesAsMigrated) {
      const owner = new pg.Client({ connectionString: url });
      await owner.connect();
      try {
        await owner.query("UPDATE stores SET pilot = false");
      } finally {
        await owner.end();
      }
    }
  }
  // an empty database has no grants yet: only its owner can do anything there
  const role = options.role ?? (migrated ? "service" : "owner");
  const serviceUrl = role === "service" ? asRole(url, SERVICE_TEST_ROLE, SERVICE_TEST_PASSWORD) : url;
  const handle = createDb({ databaseUrl: serviceUrl, databaseSsl: "disable", databaseCaFile: null, dbPoolMax: 5 });
  return {
    ...handle,
    name,
    url,
    serviceUrl,
    drop: async () => {
      await handle.close().catch(() => undefined);
      await admin((client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    },
  };
}

/** Is the process that made this database still running on this machine? */
export function ownerIsAlive(databaseName: string): boolean {
  const match = new RegExp(`^${TEST_DB_PREFIX}(\\d+)_`).exec(databaseName);
  if (!match) return false;
  try {
    // signal 0 sends nothing: it only asks whether the pid exists
    process.kill(Number(match[1]), 0);
    return true;
  } catch (error) {
    // EPERM: it exists and belongs to somebody else. Still alive.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Drops databases left behind by a run that was killed. Called once before the suite.
 * A database whose name carries the pid of a live process is left alone: it belongs to another
 * `npm test` running right now (another track, another terminal), and dropping it would fail
 * that run for no reason of its own.
 */
export async function dropLeftoverTestDatabases(): Promise<number> {
  return admin(async (client) => {
    const found = await client.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname LIKE $1", [
      `${TEST_DB_PREFIX}%`,
    ]);
    let dropped = 0;
    for (const row of found.rows) {
      if (ownerIsAlive(row.datname)) continue;
      await client.query(`DROP DATABASE IF EXISTS ${row.datname} WITH (FORCE)`);
      dropped += 1;
    }
    return dropped;
  });
}

/** A second, independent connection to the same test database, for tests about locks and races. */
export function rawClient(database: Pick<TestDatabase, "url">): pg.Client {
  return new pg.Client({ connectionString: database.url });
}
