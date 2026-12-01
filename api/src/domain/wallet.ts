import { WALLET_LIMITS } from "@/src/contract/api";

import type { Trx } from "../db/tx";
import type { WalletKind, WalletLedgerRow, WalletSourceType } from "../db/types";

/**
 * The only door to a member's wallet (schema 9): pesos, never cerezas.
 *
 * `members.wallet_balance_cop` cannot be updated directly (a trigger refuses it). A movement is
 * one row in `wallet_ledger`; its insert trigger checks that the row continues the balance
 * exactly, that a top-up credit names an approved top-up of the same member for the same amount,
 * and then moves the cached balance itself. `(source_type, source_id, kind)` is unique and a
 * top-up has at most one `topup` row (`wallet_ledger_topup_once`): a second credit is refused by
 * the database whatever the code does.
 *
 * Call it only inside `withMemberLock`, which already holds the member row.
 */

export type WalletPost = {
  kind: WalletKind;
  /** Signed and never zero. */
  deltaCop: number;
  sourceType: WalletSourceType;
  sourceId: string;
  topupId?: string | null;
  storeId?: string | null;
  actor: { type: "member" | "staff"; id: string } | { type: "system" };
  note?: string | null;
  at?: Date;
};

/** What the balance can take: `null` when the post fits, else why not. */
export function walletRoom(balanceCop: number, deltaCop: number): "below_zero" | "above_max" | null {
  const after = balanceCop + deltaCop;
  if (after < 0) return "below_zero";
  if (after > WALLET_LIMITS.maxBalanceCop) return "above_max";
  return null;
}

export async function walletBalance(trx: Trx, memberId: string): Promise<number> {
  const row = await trx.selectFrom("members").select("wallet_balance_cop").where("id", "=", memberId).executeTakeFirstOrThrow();
  return row.wallet_balance_cop;
}

/** Appends one movement and returns it. Throws a plain Error when it would leave the limits: check `walletRoom` first. */
export async function postWallet(trx: Trx, memberId: string, post: WalletPost): Promise<WalletLedgerRow> {
  if (!Number.isInteger(post.deltaCop) || post.deltaCop === 0) throw new Error("A wallet delta is a non-zero whole number of pesos");
  const balance = await walletBalance(trx, memberId);
  const room = walletRoom(balance, post.deltaCop);
  if (room !== null) throw new Error(`A wallet movement that would leave the limits (${room})`);
  return trx
    .insertInto("wallet_ledger")
    .values({
      member_id: memberId,
      delta_cop: post.deltaCop,
      balance_after_cop: balance + post.deltaCop,
      kind: post.kind,
      source_type: post.sourceType,
      source_id: post.sourceId,
      topup_id: post.topupId ?? null,
      store_id: post.storeId ?? null,
      actor_type: post.actor.type,
      actor_id: post.actor.type === "system" ? null : post.actor.id,
      note: post.note ?? null,
      ...(post.at ? { created_at: post.at } : {}),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}
