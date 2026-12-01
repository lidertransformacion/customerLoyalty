import { sql, type Transaction } from "kysely";

import { apiError } from "../lib/errors";
import type { Db } from "./client";
import type { Database, MemberRow } from "./types";

export type Trx = Transaction<Database>;

/** A pool or a transaction: what read-only helpers accept. */
export type Queryable = Db | Trx;

/** How long a request waits for another one that holds the same member. Then `503 unavailable`. */
const LOCK_TIMEOUT = "3s";

/** A plain READ COMMITTED transaction with a short lock timeout. */
export function withTransaction<T>(db: Db, work: (trx: Trx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('lock_timeout', ${LOCK_TIMEOUT}, true)`.execute(trx);
    return work(trx);
  });
}

/**
 * The per-member mutex. EVERY operation that moves cerezas, grants or revokes a stamp, creates,
 * consumes or releases a redemption, or registers or reverses a purchase runs inside this:
 * the member's row is locked with `SELECT … FOR NO KEY UPDATE` before anything is checked, so two
 * requests for the same member take turns and each sees the balance the other left.
 * (NO KEY: it serialises writers of the member without making unrelated inserts that merely
 * reference the member, such as usage events, wait for the lock.)
 *
 * LOCK FIRST, THEN WRITE. A transaction that inserts a row for the member and only then asks for
 * the lock can deadlock with another doing the same; the loser gets `503 unavailable`.
 *
 * Order inside `work`: read and check under the lock, then insert. The database refuses what the
 * code missed (unique receipt, one held redemption, the stamp exclusion, `cerezas >= 0`).
 *
 * Two members in one transaction (none on Monday): lock them in id order with `lockMember`.
 */
export function withMemberLock<T>(
  db: Db,
  memberId: string,
  work: (trx: Trx, member: MemberRow) => Promise<T>,
): Promise<T> {
  return withTransaction(db, async (trx) => {
    const member = await lockMember(trx, memberId);
    return work(trx, member);
  });
}

/** Locks one member row inside an open transaction and returns it as it is now. */
export async function lockMember(trx: Trx, memberId: string): Promise<MemberRow> {
  const member = await trx.selectFrom("members").selectAll().where("id", "=", memberId).forNoKeyUpdate().executeTakeFirst();
  if (!member || member.status === "deleted") throw apiError("member_not_found");
  return member;
}

let savepointCounter = 0;

/**
 * Runs `work` behind a savepoint. In PostgreSQL an error poisons the whole transaction; with a
 * savepoint a constraint the code expects to trip (a duplicate receipt, a stamp already held)
 * can be caught and answered while the outer transaction carries on.
 */
export async function withSavepoint<T>(trx: Trx, work: () => Promise<T>): Promise<T> {
  savepointCounter = (savepointCounter + 1) % 1_000_000;
  const name = sql.raw(`sp_${savepointCounter}`);
  await sql`SAVEPOINT ${name}`.execute(trx);
  try {
    const result = await work();
    await sql`RELEASE SAVEPOINT ${name}`.execute(trx);
    return result;
  } catch (error) {
    await sql`ROLLBACK TO SAVEPOINT ${name}`.execute(trx);
    throw error;
  }
}
