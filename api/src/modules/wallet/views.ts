import { WALLET_LIMITS, type TopupView, type WalletMovementView, type WalletView } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import type { TopupRow } from "../../db/types";
import { businessDate, startOfBusinessDate } from "../../lib/time";
import type { PaymentProvider } from "../../payments/types";

/** Newest first. */
const MOVEMENTS_SHOWN = 20;

export function toTopupView(row: TopupRow): TopupView {
  return {
    id: row.id,
    reference: row.reference,
    amountCop: row.amount_cop,
    method: row.method,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    settledAt: row.settled_at ? row.settled_at.toISOString() : null,
    bankName: row.bank_name,
  };
}

/** Approved and in-flight top-ups started on today's Bogotá business day: what `maxDailyCop` counts. */
export async function toppedUpToday(db: Queryable, memberId: string, now: Date): Promise<number> {
  const since = startOfBusinessDate(businessDate(now));
  const row = await db
    .selectFrom("topups")
    .select((eb) => eb.fn.coalesce(eb.fn.sum<number>("amount_cop"), eb.lit(0)).as("total"))
    .where("member_id", "=", memberId)
    .where("status", "in", ["created", "pending", "approved"])
    .where("created_at", ">=", since)
    .executeTakeFirst();
  return Number(row?.total ?? 0);
}

export async function openTopup(db: Queryable, memberId: string): Promise<TopupRow | null> {
  return (
    (await db.selectFrom("topups").selectAll().where("member_id", "=", memberId).where("status", "in", ["created", "pending"]).orderBy("created_at", "desc").executeTakeFirst()) ??
    null
  );
}

export async function walletView(
  db: Queryable,
  input: { memberId: string; now: Date; paymentsOn: boolean; provider: PaymentProvider | null },
): Promise<WalletView> {
  const { memberId, now, provider } = input;
  const member = await db.selectFrom("members").select("wallet_balance_cop").where("id", "=", memberId).executeTakeFirstOrThrow();
  const movements = await db
    .selectFrom("wallet_ledger as w")
    .leftJoin("topups as t", "t.id", "w.topup_id")
    .select(["w.id", "w.kind", "w.delta_cop", "w.balance_after_cop", "w.created_at", "w.store_id", "t.reference"])
    .where("w.member_id", "=", memberId)
    .orderBy("w.id", "desc")
    .limit(MOVEMENTS_SHOWN)
    .execute();
  const pending = await openTopup(db, memberId);
  const today = await toppedUpToday(db, memberId, now);
  return {
    balanceCop: member.wallet_balance_cop,
    topupsEnabled: input.paymentsOn && provider !== null,
    provider: provider?.name ?? null,
    methods: provider ? [...provider.methods] : [],
    limits: WALLET_LIMITS,
    remainingTodayCop: Math.max(0, WALLET_LIMITS.maxDailyCop - today),
    pendingTopup: pending ? toTopupView(pending) : null,
    movements: movements.map(
      (row): WalletMovementView => ({
        id: row.id,
        kind: row.kind,
        deltaCop: row.delta_cop,
        balanceAfterCop: row.balance_after_cop,
        at: row.created_at.toISOString(),
        storeId: row.store_id,
        reference: row.reference ?? null,
      }),
    ),
  };
}
