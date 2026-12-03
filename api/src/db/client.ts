import { readFileSync } from "node:fs";

import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";

import { splitDatabaseUrl, type Env } from "../env";
import type { Database } from "./types";

/**
 * The connection pool and the typed query builder.
 *
 * - Pool of 10: `db.t4g.micro` allows about 100 connections and there is one task.
 * - Every statement is cut at 5 s and an idle transaction at 30 s, so a stuck request
 *   cannot hold a member's row lock for long.
 * - `date` columns come back as `YYYY-MM-DD` strings: a business date has no time zone,
 *   and letting the driver build a `Date` would shift it by the server's offset.
 * - `bigint` stays a string (the driver's default). Only the ids of the books are bigint.
 */

const PG_DATE_OID = 1082;
pg.types.setTypeParser(PG_DATE_OID, (value) => value);

export type Db = Kysely<Database>;

export type DbHandle = {
  db: Db;
  pool: pg.Pool;
  close: () => Promise<void>;
};

export type DbOptions = Pick<Env, "databaseUrl" | "databaseSsl" | "databaseCaFile" | "dbPoolMax">;

/** TLS settings shared by the pool and the migration runner. */
export function sslConfig(options: Pick<Env, "databaseSsl" | "databaseCaFile">): pg.PoolConfig["ssl"] {
  if (options.databaseSsl === "disable") return false;
  if (!options.databaseCaFile) throw new Error(`DATABASE_CA_FILE is required when DATABASE_SSL is ${options.databaseSsl}`);
  const ca = readFileSync(options.databaseCaFile, "utf8");
  // verify-ca: the chain must end in this file's CA; the name in the certificate is not checked.
  if (options.databaseSsl === "verify-ca") return { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined };
  return { ca, rejectUnauthorized: true };
}

export function createDb(options: DbOptions): DbHandle {
  const pool = new pg.Pool({
    // `ssl*` parameters in a URL would replace the `ssl` object below inside the driver
    connectionString: splitDatabaseUrl(options.databaseUrl).url,
    ssl: sslConfig(options),
    max: options.dbPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    idle_in_transaction_session_timeout: 30_000,
    application_name: "loyalty-api",
  });
  // An idle client dropped by the server must not crash the process; the next query reconnects.
  pool.on("error", () => undefined);
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  return { db, pool, close: () => db.destroy() };
}
