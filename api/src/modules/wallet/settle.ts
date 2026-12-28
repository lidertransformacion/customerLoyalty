import { TOPUP_PENDING_EXPIRY_MINUTES, TOPUP_POLL_MIN_SECONDS } from "@/src/data/rules";

import { withMemberLock } from "../../db/tx";
import type { PaymentEventSource, TopupRow } from "../../db/types";
import { postWallet, walletBalance, walletRoom } from "../../domain/wallet";
import type { AppContext } from "../../http/context";
import { audit, type AuditActor } from "../../lib/audit";
import { addMinutes } from "../../lib/time";
import { scrubPayload } from "../../payments/scrub";
import type { ProviderStatus } from "../../payments/types";

/**
 * Where a provider's word becomes money. Every path that learns a top-up's fate goes through
 * `settleTopup`: the webhook, a poll from `GET /me/wallet/topups/:id`, the sandbox decision, and
 * the server's own expiry. It runs under the member's lock and:
 *
 *   - logs what was heard in `payment_events` (scrubbed), whatever it says;
 *   - moves the status forward only (the database refuses anything else);
 *   - on APPROVED, checks the amount the provider charged, marks the top-up approved and credits
 *     the wallet once: a second notice finds it approved and credits nothing, and the database's
 *     `wallet_ledger_topup_once` refuses a second credit even if the code were wrong;
 *   - on DECLINED, EXPIRED or ERROR moves no money.
 *
 * A top-up the server expired that the provider later calls APPROVED is credited (the money
 * moved). If that credit would take the balance over `WALLET_LIMITS.maxBalanceCop`, it stays
 * approved and uncredited, with an audit line for support to refund by hand.
 */

export type ProviderWord = {
  status: ProviderStatus;
  providerRef?: string | null;
  amountCop?: number;
  raw?: unknown;
};

const OPEN = new Set(["created", "pending"]);

export function isOpen(topup: Pick<TopupRow, "status">): boolean {
  return OPEN.has(topup.status);
}

export async function logPaymentEvent(
  ctx: AppContext,
  input: {
    topupId: string | null;
    /** Schema 18: the order payment the word was about (never together with a top-up). */
    orderPaymentId?: string | null;
    provider: string;
    providerRef: string | null;
    source: PaymentEventSource;
    status: ProviderStatus | null;
    signatureOk: boolean | null;
    raw: unknown;
    now: Date;
  },
  trx: Parameters<typeof postWallet>[0] | null = null,
): Promise<void> {
  const db = trx ?? ctx.db;
  await db
    .insertInto("payment_events")
    .values({
      topup_id: input.topupId,
      order_payment_id: input.orderPaymentId ?? null,
      provider: input.provider,
      provider_ref: input.providerRef ? input.providerRef.slice(0, 128) : null,
      source: input.source,
      status: input.status,
      signature_ok: input.source === "webhook" ? input.signatureOk : null,
      payload: JSON.stringify(scrubPayload(input.raw ?? {}) ?? {}),
      received_at: input.now,
    })
    .execute();
}

export async function settleTopup(
  ctx: AppContext,
  topupId: string,
  word: ProviderWord,
  options: { source: PaymentEventSource; signatureOk?: boolean | null; actor: AuditActor; now: Date },
): Promise<TopupRow> {
  const head = await ctx.db.selectFrom("topups").select("member_id").where("id", "=", topupId).executeTakeFirstOrThrow();
  return withMemberLock(ctx.db, head.member_id, async (trx, member) => {
    const topup = await trx.selectFrom("topups").selectAll().where("id", "=", topupId).forUpdate().executeTakeFirstOrThrow();
    const { now } = options;
    const learnedRef = !topup.provider_ref && word.providerRef ? word.providerRef.slice(0, 128) : null;

    await logPaymentEvent(
      ctx,
      {
        topupId,
        provider: topup.provider,
        providerRef: word.providerRef ?? topup.provider_ref,
        source: options.source,
        status: word.status,
        signatureOk: options.signatureOk ?? null,
        raw: word.raw,
        now,
      },
      trx,
    );

    const update = (values: Partial<Pick<TopupRow, "status" | "settled_at" | "credited_at" | "provider_ref">>) =>
      trx
        .updateTable("topups")
        .set({ ...values, ...(learnedRef && values.provider_ref === undefined ? { provider_ref: learnedRef } : {}) })
        .where("id", "=", topupId)
        .returningAll()
        .executeTakeFirstOrThrow();

    const settledAudit = (row: TopupRow, details: Record<string, unknown>) =>
      audit(trx, {
        action: "wallet.topup_settled",
        actor: options.actor,
        target: { type: "topup", id: row.id },
        at: now,
        details: { memberId: member.id, reference: row.reference, amountCop: row.amount_cop, status: row.status, via: options.source, ...details },
      });

    // still on its way: only remember the provider's id if this is the first time we hear it
    if (word.status === "pending") {
      if (topup.status === "created") return update({ status: "pending" });
      return learnedRef ? update({}) : topup;
    }
    // already decided: a repeated notice changes nothing (and never credits twice)
    if (topup.status === "approved" || topup.status === "declined" || topup.status === "error") return topup;
    if (topup.status === "expired" && word.status !== "approved") return topup;

    if (word.status !== "approved") {
      const row = await update({ status: word.status, settled_at: now });
      await settledAudit(row, { credited: false });
      return row;
    }

    if (word.amountCop !== undefined && word.amountCop !== topup.amount_cop) {
      // the provider charged something else: nothing is credited, support looks at it
      const row = topup.status === "expired" ? topup : await update({ status: "error", settled_at: now });
      await settledAudit(row, { credited: false, reason: "amount_mismatch", chargedCop: word.amountCop });
      return row;
    }

    const approved = await update({ status: "approved", settled_at: now });
    const balance = await walletBalance(trx, member.id);
    if (walletRoom(balance, approved.amount_cop) !== null) {
      await settledAudit(approved, { credited: false, reason: "max_balance" });
      return approved;
    }
    const ledger = await postWallet(trx, member.id, {
      kind: "topup",
      deltaCop: approved.amount_cop,
      sourceType: "topup",
      sourceId: approved.id,
      topupId: approved.id,
      actor: { type: "system" },
      at: now,
    });
    const credited = await update({ credited_at: now });
    await settledAudit(credited, { credited: true, ledgerId: ledger.id, balanceAfterCop: ledger.balance_after_cop });
    return credited;
  });
}

/**
 * A top-up as it stands now. While it is open: asks the provider (at most every
 * `TOPUP_POLL_MIN_SECONDS`, or always with `force`) and settles what it hears; once it is older
 * than `TOPUP_PENDING_EXPIRY_MINUTES` and still open, expires it. A provider that cannot be
 * reached is not an error for the reader: the top-up stays as it was.
 */
export type WarnLog = { warn: (object: Record<string, unknown>, message: string) => void };

export async function refreshTopup(ctx: AppContext, topup: TopupRow, now: Date, options: { force?: boolean; source?: "poll" | "sandbox"; actor: AuditActor; log: WarnLog }): Promise<TopupRow> {
  if (!isOpen(topup)) return topup;
  const provider = ctx.payments && ctx.payments.name === topup.provider ? ctx.payments : null;
  let current = topup;

  if (provider && current.status === "pending") {
    const since = new Date(now.getTime() - TOPUP_POLL_MIN_SECONDS * 1000);
    // one asker per window, across requests and tasks
    const claimed = await ctx.db
      .updateTable("topups")
      .set({ last_checked_at: now })
      .where("id", "=", current.id)
      .where("status", "=", "pending")
      .$if(!options.force, (query) => query.where((eb) => eb.or([eb("last_checked_at", "is", null), eb("last_checked_at", "<=", since)])))
      .returning("id")
      .executeTakeFirst();
    if (claimed) {
      try {
        const word = await provider.fetchStatus({ providerRef: current.provider_ref, reference: current.reference });
        current = await settleTopup(ctx, current.id, word, { source: options.source ?? "poll", actor: options.actor, now });
      } catch (error) {
        // the error's name and message only: a provider's answer can quote what was sent to it
        options.log.warn({ topupId: current.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "payment provider unreachable");
      }
    }
  }

  if (isOpen(current) && now.getTime() >= addMinutes(current.created_at, TOPUP_PENDING_EXPIRY_MINUTES).getTime()) {
    current = await settleTopup(ctx, current.id, { status: "expired", raw: { reason: "timeout" } }, { source: "expiry", actor: { type: "system" }, now });
  }
  return current;
}

/** The member's open top-up, refreshed (used before starting another and when the wallet is read). */
export async function refreshOpenTopups(ctx: AppContext, memberId: string, now: Date, options: { actor: AuditActor; log: WarnLog }): Promise<void> {
  const open = await ctx.db.selectFrom("topups").selectAll().where("member_id", "=", memberId).where("status", "in", ["created", "pending"]).execute();
  for (const topup of open) await refreshTopup(ctx, topup, now, options);
}
