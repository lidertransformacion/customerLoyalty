import type { LedgerKind, LedgerLabelArgs } from "@/src/contract/api";
import { RULE_VERSION, STAMP_BONUS } from "@/src/data/rules";

import type { Trx } from "../db/tx";
import type { LedgerRow, LedgerSourceType, StampRow } from "../db/types";
import { apiError } from "../lib/errors";

/**
 * The only door to a member's balance.
 *
 * `members.cerezas` cannot be updated directly (a trigger refuses it). A movement is one row in
 * `cereza_ledger`, and the insert trigger checks that the row continues the balance exactly and
 * then moves the cached balance itself. So the balance always equals the last `balance_after`.
 *
 * Call `postLedger` only inside `withMemberLock` (it takes a transaction, not the pool, for that
 * reason). It reads the balance under the lock each time, so several posts in one transaction
 * chain correctly.
 *
 * `(sourceType, sourceId, kind, seq)` is unique: `postLedger` posting the same source twice is
 * refused by the database (23505). Three ways to post, and no fourth:
 *   - `postLedger`      a movement that must happen once; a repeat is an error.
 *   - `postLedgerOnce`  a movement a retry may ask for again (an adjustment keyed by its
 *                       Idempotency-Key): the second call returns the first row and moves nothing.
 *   - `takeBack`        a reversal: takes what is left, up to an amount, and records the shortfall
 *                       as the member's debt (0003).
 *
 * THE DEBT (0003). Each row also carries `debt_delta` and `debt_after`, checked and applied by the
 * same triggers as the balance (`members.debt` has the same single door). Only a reversal that
 * comes up short raises it, in its own row. Every credit (`delta > 0`) posted while the member owes
 * is followed, in the same transaction, by a `debt_repayment` row that takes as much of it as the
 * debt needs (`delta = debt_delta < 0`, source: the credit row). So a member who owes has a balance
 * of zero (a deferred trigger checks it at commit), and every credit, whatever posts it, pays first.
 * Never write `INSERT INTO cereza_ledger … ON CONFLICT DO NOTHING` by hand. The triggers keep the
 * balance right even then (a skipped row moves nothing), but a stale `balance_after` on the
 * replay is refused as "out of step" instead of being skipped quietly.
 */

export type LedgerActor = { type: "member" | "staff"; id: string } | { type: "system" };

export type LedgerPost = {
  kind: LedgerKind;
  /** Signed and never zero. */
  delta: number;
  sourceType: LedgerSourceType;
  /** The id of the purchase, stamp, redemption, member (for `signup`) or request (for `adjustment`). */
  sourceId: string;
  seq?: number;
  purchaseId?: string | null;
  redemptionId?: string | null;
  stampId?: string | null;
  storeId?: string | null;
  actor: LedgerActor;
  labelArgs?: LedgerLabelArgs;
  /** Mandatory for `adjustment`. Staff eyes only. */
  note?: string | null;
  at?: Date;
  /** 0003. Only `takeBack` (a reversal that came up short) and the repayment set it. */
  debtDelta?: number;
};

/**
 * Appends one movement. Throws `409 insufficient_cerezas` (with `details.missing`) when a negative
 * delta is larger than the balance. A reversal, which takes "whatever is left", uses `takeBack`.
 */
export async function postLedger(trx: Trx, memberId: string, post: LedgerPost): Promise<LedgerRow> {
  const debtDelta = post.debtDelta ?? 0;
  if (!Number.isInteger(post.delta) || !Number.isInteger(debtDelta) || (post.delta === 0 && debtDelta === 0)) {
    throw new Error("A ledger delta is a non-zero integer (a reversal that only records debt has delta 0 and debtDelta > 0)");
  }
  const account = await currentAccount(trx, memberId);
  const balanceAfter = account.cerezas + post.delta;
  if (balanceAfter < 0) throw apiError("insufficient_cerezas", { details: { missing: -balanceAfter } });
  const debtAfter = account.debt + debtDelta;
  if (debtAfter < 0) throw new Error("A repayment larger than the debt");
  const row = await insertRow(trx, memberId, post, balanceAfter, debtDelta, debtAfter);
  // a credit while the member owes: the debt is paid first, in a row of its own
  if (row.delta > 0 && debtAfter > 0) {
    const paid = Math.min(row.delta, debtAfter);
    await insertRow(
      trx,
      memberId,
      {
        kind: "debt_repayment",
        delta: -paid,
        sourceType: "ledger",
        sourceId: row.id,
        purchaseId: row.purchase_id,
        redemptionId: row.redemption_id,
        stampId: row.stamp_id,
        storeId: row.store_id,
        actor: post.actor,
        labelArgs: {},
        ...(post.at ? { at: post.at } : {}),
      },
      balanceAfter - paid,
      -paid,
      debtAfter - paid,
    );
  }
  return row;
}

function insertRow(trx: Trx, memberId: string, post: LedgerPost, balanceAfter: number, debtDelta: number, debtAfter: number): Promise<LedgerRow> {
  return trx
    .insertInto("cereza_ledger")
    .values({
      member_id: memberId,
      delta: post.delta,
      balance_after: balanceAfter,
      debt_delta: debtDelta,
      debt_after: debtAfter,
      kind: post.kind,
      source_type: post.sourceType,
      source_id: post.sourceId,
      seq: post.seq ?? 0,
      purchase_id: post.purchaseId ?? null,
      redemption_id: post.redemptionId ?? null,
      stamp_id: post.stampId ?? null,
      store_id: post.storeId ?? null,
      actor_type: post.actor.type,
      actor_id: post.actor.type === "system" ? null : post.actor.id,
      label_args: JSON.stringify(post.labelArgs ?? {}),
      note: post.note ?? null,
      rule_version: RULE_VERSION,
      ...(post.at ? { created_at: post.at } : {}),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** The balance and the debt right now, under the member lock the caller already holds. */
export async function currentAccount(trx: Trx, memberId: string): Promise<{ cerezas: number; debt: number }> {
  const row = await trx.selectFrom("members").select(["cerezas", "debt"]).where("id", "=", memberId).forNoKeyUpdate().executeTakeFirst();
  if (!row) throw apiError("member_not_found");
  return row;
}

/** The balance right now, under the member lock the caller already holds. */
export async function currentBalance(trx: Trx, memberId: string): Promise<number> {
  return (await currentAccount(trx, memberId)).cerezas;
}

/** The row a source already posted, if it did. */
export async function findLedgerRow(
  trx: Trx,
  source: Pick<LedgerPost, "sourceType" | "sourceId" | "kind" | "seq">,
): Promise<LedgerRow | null> {
  const row = await trx
    .selectFrom("cereza_ledger")
    .selectAll()
    .where("source_type", "=", source.sourceType)
    .where("source_id", "=", source.sourceId)
    .where("kind", "=", source.kind)
    .where("seq", "=", source.seq ?? 0)
    .executeTakeFirst();
  return row ?? null;
}

/**
 * Posts unless this source already did: the idempotent door, for a request that may be retried.
 * Under the member lock the read and the insert cannot interleave with another call for the same
 * member, so there is no race to lose. A replay that names another member or another amount is
 * `409 idempotency_key_reused`.
 */
export async function postLedgerOnce(trx: Trx, memberId: string, post: LedgerPost): Promise<{ row: LedgerRow; replayed: boolean }> {
  // lock first: the balance read inside postLedger would take the same lock anyway
  await currentBalance(trx, memberId);
  const existing = await findLedgerRow(trx, post);
  if (existing) {
    if (existing.member_id !== memberId || existing.delta !== post.delta) throw apiError("idempotency_key_reused");
    return { row: existing, replayed: true };
  }
  return { row: await postLedger(trx, memberId, post), replayed: false };
}

export type TakeBack = {
  /** The row written, or null when there was nothing to take and nothing owed. */
  row: LedgerRow | null;
  /** Cerezas really taken (0 to `wanted`). */
  taken: number;
  /** What had already been spent: recorded as the member's debt in the same row (0003). */
  shortfall: number;
};

/**
 * Takes back up to `wanted` cerezas and never drives the balance below zero: the clamp of a
 * reversal. What is missing becomes debt (`debt_delta` of the same row), which every later credit
 * pays first. One row, even when nothing was left to take (`delta` 0, `debt_delta` = the shortfall);
 * none when `wanted` is 0. `post.delta` is ignored; pass the positive amount as `wanted`.
 */
export async function takeBack(trx: Trx, memberId: string, wanted: number, post: Omit<LedgerPost, "delta" | "debtDelta">): Promise<TakeBack> {
  if (!Number.isInteger(wanted) || wanted < 0) throw new Error("takeBack needs a non-negative integer");
  const balance = await currentBalance(trx, memberId);
  const taken = Math.min(wanted, balance);
  const shortfall = wanted - taken;
  if (wanted === 0) return { row: null, taken, shortfall };
  return { row: await postLedger(trx, memberId, { ...post, delta: -taken, debtDelta: shortfall }), taken, shortfall };
}

/** The 20 cerezas a new stamp brings. Welcome stamps bring none: do not call this for them. */
export function postStampBonus(trx: Trx, stamp: StampRow, actor: LedgerActor, at?: Date): Promise<LedgerRow> {
  return postLedger(trx, stamp.member_id, {
    kind: "stamp_bonus",
    delta: STAMP_BONUS,
    sourceType: "stamp",
    sourceId: stamp.id,
    stampId: stamp.id,
    purchaseId: stamp.purchase_id,
    storeId: stamp.store_id,
    actor,
    labelArgs: { stampKey: stamp.stamp_key, stampFamily: stamp.family },
    ...(at ? { at } : {}),
  });
}
