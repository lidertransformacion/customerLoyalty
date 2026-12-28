import { randomInt } from "node:crypto";

import { WALLET_LIMITS, type CreateTopupRequest, type CreateTopupResponse, type PseBankView, type TopupNext } from "@/src/contract/api";
import { PSE_BANKS_CACHE_MINUTES, WALLET_MIN_VERIFICATION_LEVEL } from "@/src/data/rules";

import { withMemberLock, withSavepoint, type Queryable } from "../../db/tx";
import type { TopupRow } from "../../db/types";
import { walletRoom } from "../../domain/wallet";
import { requestOrigin } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, pgCode } from "../../lib/errors";
import { isSandboxProvider } from "../../payments/sandbox";
import type { CheckoutStart, PaymentProvider } from "../../payments/types";
import { isOpen, logPaymentEvent, refreshOpenTopups, refreshTopup, settleTopup } from "./settle";
import { openTopup, toppedUpToday, toTopupView, walletView } from "./views";

/**
 * The member's side of the wallet (schema 9). Decisions, written down once:
 *
 * - ONE TOP-UP IN FLIGHT. While one is `created` or `pending`, starting another is
 *   `409 conflict` (the app shows `pendingTopup` from `GET /me/wallet` and polls it). Before
 *   refusing, the open one is refreshed with the provider, so a decided or stale one gets out of
 *   the way. The database holds the rule too (`topups_one_open`).
 * - EXPIRY. An open top-up older than `TOPUP_PENDING_EXPIRY_MINUTES` (60) is expired the next time
 *   anyone reads it, after one last question to the provider. A late APPROVED still credits it.
 * - LIMITS. `WALLET_LIMITS`: each top-up between `minTopupCop` and `maxTopupCop`; approved and
 *   in-flight top-ups of the Bogotá day at most `maxDailyCop`; the balance plus the top-up at most
 *   `maxBalanceCop`. Refusals are `422 amount_out_of_range` with `fields.amountCop` =
 *   `out_of_range | daily_limit | balance_limit`.
 * - IDEMPOTENT. The same `Idempotency-Key` returns the first top-up and its redirect; the same key
 *   with another amount or method is `409 idempotency_key_reused`.
 * - A PROVIDER THAT FAILS while starting it leaves the top-up `error` (no money) and answers 201
 *   with `next: { kind: "none" }`: the app says it could not start and offers to try again.
 * - NO PROVIDER configured: `403 feature_off` with `details.flag: "payments"`, the same answer as
 *   the flag being off.
 */

/** No 0/O, 1/I/L or U: read aloud to support without doubt. Same alphabet as the database check. */
const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

/** `R-` for a top-up; `P-` for an order payment (schema 18), so a notice is told apart by its reference. */
export function newReference(prefix: "R-" | "P-" = "R-"): string {
  let out: string = prefix;
  for (let index = 0; index < 6; index += 1) out += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return out;
}

/** Where the provider sends the member back: the app's page of that top-up. */
export function returnUrlOf(ctx: AppContext, topupId: string): string {
  return `${ctx.env.publicOrigin}/home/recargar/${topupId}`;
}

function memberActor(id: string) {
  return { type: "member" as const, id };
}

function noProvider(): never {
  throw apiError("feature_off", { message: "No payment provider is configured on this server.", details: { flag: "payments" } });
}

/* ---------- the banks, cached per provider ---------- */

const bankCache = new WeakMap<PaymentProvider, { at: number; banks: PseBankView[] }>();

async function banksOf(provider: PaymentProvider, now: Date): Promise<PseBankView[]> {
  if (!provider.methods.includes("pse")) return [];
  const cached = bankCache.get(provider);
  if (cached && now.getTime() - cached.at < PSE_BANKS_CACHE_MINUTES * 60_000) return cached.banks;
  let banks: PseBankView[];
  try {
    banks = await provider.listPseBanks();
  } catch (error) {
    if (cached) return cached.banks;
    throw apiError("unavailable", { message: "The payment provider did not answer.", retryAfter: 5, cause: error });
  }
  bankCache.set(provider, { at: now.getTime(), banks });
  return banks;
}

/* ---------- GET /me/wallet ---------- */

export const getWallet: Handler<"wallet.get"> = async ({ member, ctx, now, request }) => {
  await refreshOpenTopups(ctx, member.id, now, { actor: memberActor(member.id), log: request.log });
  const flags = await ctx.flags.all();
  return { wallet: await walletView(ctx.db, { memberId: member.id, now, paymentsOn: flags.payments, provider: ctx.payments }) };
};

/* ---------- GET /me/wallet/pse-banks ---------- */

export const pseBanks: Handler<"wallet.pseBanks"> = async ({ ctx, now }) => {
  const provider = ctx.payments ?? noProvider();
  return { banks: await banksOf(provider, now) };
};

/* ---------- POST /me/wallet/topups ---------- */

function nextOf(row: TopupRow): TopupNext {
  return row.status === "pending" && row.redirect_url ? { kind: "redirect", url: row.redirect_url } : { kind: "none" };
}

function replayOf(row: TopupRow, body: CreateTopupRequest): CreateTopupResponse {
  if (row.amount_cop !== body.amountCop || row.method !== body.method) throw apiError("idempotency_key_reused");
  return { topup: toTopupView(row), next: nextOf(row) };
}

async function byKey(db: Queryable, memberId: string, key: string): Promise<TopupRow | undefined> {
  return db.selectFrom("topups").selectAll().where("member_id", "=", memberId).where("idempotency_key", "=", key).executeTakeFirst();
}

export const createTopup: Handler<"wallet.createTopup"> = async ({ member, body, idempotencyKey, ctx, now, request }) => {
  const provider = ctx.payments ?? noProvider();

  const first = await byKey(ctx.db, member.id, idempotencyKey);
  if (first) return replayOf(first, body);

  if (!provider.methods.includes(body.method)) throw apiError("validation_failed", { fields: { method: "unavailable" } });
  if (body.method === "pse" && !body.pse) throw apiError("validation_failed", { fields: { pse: "required" } });
  if (body.amountCop < WALLET_LIMITS.minTopupCop || body.amountCop > WALLET_LIMITS.maxTopupCop) {
    throw apiError("amount_out_of_range", { fields: { amountCop: "out_of_range" } });
  }
  let bankName: string | null = null;
  if (body.method === "pse" && body.pse) {
    const bank = (await banksOf(provider, now)).find((item) => item.code === body.pse?.bankCode);
    if (!bank) throw apiError("validation_failed", { fields: { "pse.bankCode": "unknown" } });
    bankName = bank.name;
  }

  // a decided or stale top-up gets out of the way before the one-at-a-time rule is applied
  await refreshOpenTopups(ctx, member.id, now, { actor: memberActor(member.id), log: request.log });

  const created = await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    const again = await byKey(trx, locked.id, idempotencyKey);
    if (again) return { replay: again };
    // money only goes into an account whose owner is verified (level 2: provider or in person)
    if (locked.verification_level < WALLET_MIN_VERIFICATION_LEVEL) {
      throw apiError("verification_required", { details: { requiredLevel: WALLET_MIN_VERIFICATION_LEVEL, currentLevel: locked.verification_level } });
    }
    if (await openTopup(trx, locked.id)) {
      throw apiError("conflict", { message: "A top-up is already in progress: wait for it or finish it first." });
    }
    if ((await toppedUpToday(trx, locked.id, now)) + body.amountCop > WALLET_LIMITS.maxDailyCop) {
      throw apiError("amount_out_of_range", { fields: { amountCop: "daily_limit" } });
    }
    if (walletRoom(locked.wallet_balance_cop, body.amountCop) !== null) {
      throw apiError("amount_out_of_range", { fields: { amountCop: "balance_limit" } });
    }

    const pse = body.method === "pse" ? body.pse : undefined;
    let row: TopupRow | null = null;
    for (let attempt = 0; row === null; attempt += 1) {
      try {
        row = await withSavepoint(trx, () =>
          trx
            .insertInto("topups")
            .values({
              member_id: locked.id,
              reference: newReference(),
              amount_cop: body.amountCop,
              method: body.method,
              provider: provider.name,
              idempotency_key: idempotencyKey,
              bank_code: pse?.bankCode ?? null,
              bank_name: bankName,
              payer_document_type: pse?.documentType ?? null,
              payer_document_last4: pse ? pse.documentNumber.slice(-4).toUpperCase() : null,
              created_at: now,
            })
            .returningAll()
            .executeTakeFirstOrThrow(),
        );
      } catch (error) {
        // a reference already taken (one in 729 million): draw again
        if (pgCode(error) === "23505" && (error as { constraint?: string }).constraint === "topups_reference_key" && attempt < 5) continue;
        throw error;
      }
    }
    await audit(trx, {
      action: "wallet.topup_created",
      actor: memberActor(locked.id),
      target: { type: "topup", id: row.id },
      ...requestOrigin(request),
      at: now,
      details: { memberId: locked.id, reference: row.reference, amountCop: row.amount_cop, method: row.method, provider: provider.name, bankCode: row.bank_code },
    });
    return { row };
  });
  if (created.replay) return replayOf(created.replay, body);
  const row = created.row;
  if (!row) throw new Error("unreachable: the insert loop ends with a row");

  // the provider is called outside the transaction: a slow bank must not hold the member's lock
  const topup = { id: row.id, reference: row.reference, amountCop: row.amount_cop };
  const returnUrl = returnUrlOf(ctx, row.id);
  let start: CheckoutStart;
  try {
    start =
      body.method === "pse" && body.pse
        ? await provider.createPse({ topup, payer: { ...body.pse, fullName: member.row.name }, returnUrl })
        : await provider.createCardCheckout({ topup, returnUrl });
  } catch (error) {
    request.log.warn({ topupId: row.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "payment provider refused the top-up");
    const failed = await settleTopup(ctx, row.id, { status: "error", raw: { stage: "create" } }, { source: "create", actor: memberActor(member.id), now });
    return { topup: toTopupView(failed), next: { kind: "none" } };
  }

  const sent = await ctx.db
    .updateTable("topups")
    .set({ status: "pending", provider_ref: start.providerRef ? start.providerRef.slice(0, 128) : null, redirect_url: start.redirectUrl, last_checked_at: now })
    .where("id", "=", row.id)
    .where("status", "=", "created")
    .returningAll()
    .executeTakeFirst();
  await logPaymentEvent(ctx, { topupId: row.id, provider: provider.name, providerRef: start.providerRef, source: "create", status: "pending", signatureOk: null, raw: { method: row.method }, now });
  // a notice can beat us here (it found the top-up by its reference): answer what it decided
  const current = sent ?? (await ctx.db.selectFrom("topups").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow());
  return { topup: toTopupView(current), next: sent ? { kind: "redirect", url: start.redirectUrl } : nextOf(current) };
};

/* ---------- GET /me/wallet/topups/:id and the sandbox ---------- */

async function ownTopup(ctx: AppContext, memberId: string, id: string): Promise<TopupRow> {
  const row = await ctx.db.selectFrom("topups").selectAll().where("id", "=", id).where("member_id", "=", memberId).executeTakeFirst();
  // another member's top-up does not exist for this one
  if (!row) throw apiError("not_found");
  return row;
}

async function balanceOf(ctx: AppContext, memberId: string): Promise<number> {
  const row = await ctx.db.selectFrom("members").select("wallet_balance_cop").where("id", "=", memberId).executeTakeFirstOrThrow();
  return row.wallet_balance_cop;
}

export const getTopup: Handler<"wallet.topup"> = async ({ member, params, ctx, now, request }) => {
  const row = await ownTopup(ctx, member.id, params.id);
  const current = await refreshTopup(ctx, row, now, { actor: memberActor(member.id), log: request.log });
  return { topup: toTopupView(current), balanceCop: await balanceOf(ctx, member.id) };
};

export const sandboxDecide: Handler<"wallet.sandboxDecide"> = async ({ member, params, body, ctx, now, request }) => {
  const provider = ctx.payments;
  // outside development the route does not exist
  if (!isSandboxProvider(provider)) throw apiError("not_found");
  const row = await ownTopup(ctx, member.id, params.id);
  if (row.provider !== provider.name) throw apiError("not_found");
  let current = row;
  if (isOpen(row) && row.provider_ref) {
    provider.decide(row.provider_ref, body.outcome);
    current = await refreshTopup(ctx, row, now, { force: true, source: "sandbox", actor: memberActor(member.id), log: request.log });
  }
  // already decided: the same answer again, and no second credit
  return { topup: toTopupView(current), balanceCop: await balanceOf(ctx, member.id) };
};
