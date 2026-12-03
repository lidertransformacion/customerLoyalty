import { sql } from "kysely";

import type { AdminPointsResponse, IssuedKind, LedgerKind, RewardStat } from "@/src/contract/api";
import { PAID_REWARDS, RATIO_MIN_BASE, REDEMPTION_RATE_MIN_DAYS, REWARDS } from "@/src/data/rules";

import type { Queryable } from "../../../db/tx";
import { addDaysToDate, programStart, resolveRange } from "../../../domain/analytics";
import { currentRewardValues } from "../../../domain/rewards";
import { BUSINESS_TZ, endOfBusinessDate, startOfBusinessDate } from "../../../lib/time";
import type { AdminRoutes } from "../shared";
import {
  accountsNow,
  analyticsAnswer,
  assertStoreExists,
  DEFAULT_RANGE_DAYS,
  endOf,
  exposureNow,
  programmeWideOnly,
  rangeQuery,
  ratioOf,
  scopeOf,
} from "./common";

/**
 * `GET /admin/analytics/points`: Cerezas y canjes. Names nobody, so it writes no audit row.
 *
 * - `issued`, `issuedByKind`, `redeemed`, `byDay`: the ledger in the range, net, on the date of each
 *   row; with a store, a row's own store or, for a redemption, the store that handed it over.
 *   `purchase` gathers the ticket, the grain bonus, the prepaid bonus and the card's bonus (schema 7); `other` the invitation,
 *   the migration and the expiry.
 * - `redemptionRate` and `redeemerRate`: from programme start to `to`, whole programme
 *   (`programme_wide_only` with a store).
 * - `byReward`: delivered (not voided) redemptions and voided ones by the date of the hand-over
 *   and its store; `expiredOrReleased` by the date the reward was held, and only without a store
 *   (a hold that never reached a counter has no store).
 * - `heldNow`, `balanceBands`, `exposure`: now. Bands and exposure follow the home store.
 * - `reconciliation`: all time, whole programme, whatever the filter says.
 */

const REDEMPTION_KINDS: readonly LedgerKind[] = ["redemption", "redemption_release"];

const ISSUED_KIND: Record<LedgerKind, IssuedKind | null> = {
  welcome: "welcome",
  purchase: "purchase",
  grain_bonus: "purchase",
  prepaid_bonus: "purchase",
  // schema 7: the card's multiplier rides on the ticket
  tier_bonus: "purchase",
  stamp_bonus: "stamp_bonus",
  adjustment: "adjustment",
  reversal: "reversal",
  // a credit that went to pay a debt: cerezas taken back, like the reversal that made the debt
  debt_repayment: "reversal",
  invitation: "other",
  migration: "other",
  expiry: "other",
  redemption: null,
  redemption_release: null,
};

/** Balance bands cut at the reward prices, `to` inclusive: 0–149, 150–299, 300–999, 1.000 and above. */
function bandCuts(): number[] {
  // the welcome (0 cerezas) cuts nothing
  return [...new Set(PAID_REWARDS.map((reward) => reward.points))].sort((a, b) => a - b);
}

async function ledgerByDayAndKind(db: Queryable, from: string, to: string, storeId: string | null) {
  const result = await sql<{ date: string; kind: LedgerKind; delta: string }>`
    SELECT to_char(timezone(${BUSINESS_TZ}, l.created_at), 'YYYY-MM-DD') AS date, l.kind, sum(l.delta) AS delta
      FROM cereza_ledger l
      JOIN members m ON m.id = l.member_id
      LEFT JOIN redemptions r ON r.id = l.redemption_id
     WHERE m.is_test = false
       AND l.created_at >= ${startOfBusinessDate(from, BUSINESS_TZ)} AND l.created_at < ${endOfBusinessDate(to, BUSINESS_TZ)}
       ${storeId === null ? sql`` : sql`AND coalesce(l.store_id, r.consumed_store_id) = ${storeId}`}
     GROUP BY 1, 2
  `.execute(db);
  return result.rows.map((row) => ({ date: row.date, kind: row.kind, delta: Number(row.delta) }));
}

export function registerPointsRoute(routes: AdminRoutes): void {
  routes.handle("admin.points", { query: rangeQuery }, async ({ query, ctx, now, request }) => {
    const range = resolveRange(query, now, DEFAULT_RANGE_DAYS);
    const { storeId, from, to } = range;

    return analyticsAnswer(ctx.db, request, "points", async (trx): Promise<AdminPointsResponse> => {
      await assertStoreExists(trx, storeId);
      const start = await programStart(trx);
      const scope = scopeOf(range, start, now);
      const days = scope.daysSinceStart;

      // the ledger in the range: by kind and by day
      const issuedByKind: Record<IssuedKind, number> = { welcome: 0, purchase: 0, stamp_bonus: 0, adjustment: 0, reversal: 0, other: 0 };
      const byDay = new Map<string, { issued: number; redeemed: number }>();
      for (let date = from; date <= to; date = addDaysToDate(date, 1)) byDay.set(date, { issued: 0, redeemed: 0 });
      let issued = 0;
      let redeemed = 0;
      for (const row of await ledgerByDayAndKind(trx, from, to, storeId)) {
        const day = byDay.get(row.date);
        const kind = ISSUED_KIND[row.kind];
        if (kind === null) {
          redeemed -= row.delta;
          if (day) day.redeemed -= row.delta;
        } else {
          issued += row.delta;
          issuedByKind[kind] += row.delta;
          if (day) day.issued += row.delta;
        }
      }

      // cumulative, whole programme, to the end of `to`
      const cumulative = await sql<{ issued: string; redeemed: string }>`
        SELECT coalesce(sum(l.delta) FILTER (WHERE l.kind NOT IN (${sql.join(REDEMPTION_KINDS)})), 0) AS issued,
               coalesce(-sum(l.delta) FILTER (WHERE l.kind IN (${sql.join(REDEMPTION_KINDS)})), 0) AS redeemed
          FROM cereza_ledger l JOIN members m ON m.id = l.member_id
         WHERE m.is_test = false AND l.created_at < ${endOf(to)}
      `.execute(trx);
      const cumulativeRow = cumulative.rows[0];
      let redemptionRate = ratioOf(
        { numerator: Number(cumulativeRow?.redeemed ?? 0), denominator: Number(cumulativeRow?.issued ?? 0) },
        { minDays: REDEMPTION_RATE_MIN_DAYS, days },
      );

      const redeemers = await sql<{ denominator: string; numerator: string }>`
        SELECT count(*) AS denominator,
               count(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM redemptions r
                  WHERE r.member_id = x.member_id AND r.status = 'consumed' AND r.voided_at IS NULL
                    AND r.consumed_at < ${endOf(to)})) AS numerator
          FROM (SELECT DISTINCT member_id FROM analytics_visit_days WHERE business_date <= ${to}::date) x
      `.execute(trx);
      const redeemersRow = redeemers.rows[0];
      let redeemerRate = ratioOf(
        { numerator: Number(redeemersRow?.numerator ?? 0), denominator: Number(redeemersRow?.denominator ?? 0) },
        { minBase: RATIO_MIN_BASE, days },
      );
      if (storeId !== null) {
        redemptionRate = programmeWideOnly(redemptionRate);
        redeemerRate = programmeWideOnly(redeemerRate);
      }

      // rewards
      const rewardRows = await sql<{
        reward_id: string;
        redemptions: string;
        cerezas: string;
        value: string;
        cost_total: string;
        cost_missing: string;
        at_counter: string;
        in_app: string;
        voided: string;
      }>`
        SELECT r.reward_id,
               count(*) FILTER (WHERE r.voided_at IS NULL) AS redemptions,
               coalesce(sum(r.cost) FILTER (WHERE r.voided_at IS NULL), 0) AS cerezas,
               coalesce(sum(r.value_cop) FILTER (WHERE r.voided_at IS NULL), 0) AS value,
               coalesce(sum(r.cost_cop) FILTER (WHERE r.voided_at IS NULL), 0) AS cost_total,
               count(*) FILTER (WHERE r.voided_at IS NULL AND r.cost_cop IS NULL) AS cost_missing,
               count(*) FILTER (WHERE r.voided_at IS NULL AND r.initiated_by = 'counter') AS at_counter,
               count(*) FILTER (WHERE r.voided_at IS NULL AND r.initiated_by = 'member') AS in_app,
               count(*) FILTER (WHERE r.voided_at IS NOT NULL) AS voided
          FROM redemptions r JOIN members m ON m.id = r.member_id
         WHERE m.is_test = false AND r.status = 'consumed'
           AND r.consumed_at >= ${startOfBusinessDate(from, BUSINESS_TZ)} AND r.consumed_at < ${endOfBusinessDate(to, BUSINESS_TZ)}
           ${storeId === null ? sql`` : sql`AND r.consumed_store_id = ${storeId}`}
         GROUP BY r.reward_id
      `.execute(trx);
      const closedRows =
        storeId === null
          ? (
              await sql<{ reward_id: string; n: string }>`
                SELECT r.reward_id, count(*) AS n
                  FROM redemptions r JOIN members m ON m.id = r.member_id
                 WHERE m.is_test = false AND r.status IN ('expired', 'released')
                   AND r.created_at >= ${startOfBusinessDate(from, BUSINESS_TZ)} AND r.created_at < ${endOfBusinessDate(to, BUSINESS_TZ)}
                 GROUP BY r.reward_id
              `.execute(trx)
            ).rows
          : [];
      const values = await currentRewardValues(trx);
      const byRewardRow = new Map(rewardRows.rows.map((row) => [row.reward_id, row]));
      const closed = new Map(closedRows.map((row) => [row.reward_id, Number(row.n)]));
      const byReward: RewardStat[] = REWARDS.map((reward) => {
        const row = byRewardRow.get(reward.id);
        const value = values.get(reward.id);
        const delivered = Number(row?.redemptions ?? 0);
        return {
          rewardId: reward.id,
          points: reward.points,
          menuPriceCop: value?.menuPriceCop ?? null,
          costCop: value?.costCop ?? null,
          provisional: !value || value.setBy === null,
          redemptions: delivered,
          cerezas: Number(row?.cerezas ?? 0),
          valueCop: Number(row?.value ?? 0),
          costTotalCop: Number(row?.cost_missing ?? 0) > 0 ? null : Number(row?.cost_total ?? 0),
          atCounter: Number(row?.at_counter ?? 0),
          inApp: Number(row?.in_app ?? 0),
          voided: Number(row?.voided ?? 0),
          expiredOrReleased: closed.get(reward.id) ?? 0,
        };
      });

      // now
      const held = await sql<{ cerezas: string }>`
        SELECT coalesce(sum(r.cost), 0) AS cerezas
          FROM redemptions r JOIN members m ON m.id = r.member_id
         WHERE m.is_test = false AND r.status = 'held' AND r.expires_at > ${now}
      `.execute(trx);
      const accounts = await accountsNow(trx, storeId);
      const { exposure } = await exposureNow(trx, accounts.outstanding);

      const cuts = bandCuts();
      const bandIndex = sql.join(
        cuts.map((cut, index) => sql`WHEN m.cerezas < ${cut}::int THEN ${index}::int`),
        sql` `,
      );
      const bandRows = await sql<{ band: number; members: string; cerezas: string }>`
        SELECT CASE ${bandIndex} ELSE ${cuts.length}::int END AS band, count(*) AS members, coalesce(sum(m.cerezas), 0) AS cerezas
          FROM members m
         WHERE m.is_test = false AND m.status <> 'deleted'
           ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`}
         GROUP BY 1
      `.execute(trx);
      const bandCounts = new Map(bandRows.rows.map((row) => [Number(row.band), row]));
      const balanceBands = [0, ...cuts].map((bandFrom, index) => {
        const row = bandCounts.get(index);
        const next = cuts[index];
        return { from: bandFrom, to: next === undefined ? null : next - 1, members: Number(row?.members ?? 0), cerezas: Number(row?.cerezas ?? 0) };
      });

      // the books, all time
      const ledgerNet = await sql<{ net: string }>`
        SELECT coalesce(sum(l.delta), 0) AS net FROM cereza_ledger l JOIN members m ON m.id = l.member_id WHERE m.is_test = false
      `.execute(trx);
      const balances = await sql<{ live: string; deleted: string }>`
        SELECT coalesce(sum(cerezas) FILTER (WHERE status <> 'deleted'), 0) AS live,
               coalesce(sum(cerezas) FILTER (WHERE status = 'deleted'), 0) AS deleted
          FROM members WHERE is_test = false
      `.execute(trx);
      const debts = await sql<{ ledger: string; outstanding: string; members: string }>`
        SELECT (SELECT coalesce(sum(l.debt_delta), 0) FROM cereza_ledger l JOIN members m ON m.id = l.member_id WHERE m.is_test = false) AS ledger,
               coalesce(sum(debt), 0) AS outstanding,
               count(*) FILTER (WHERE debt > 0) AS members
          FROM members WHERE is_test = false
      `.execute(trx);
      const debtLedger = Number(debts.rows[0]?.ledger ?? 0);
      const debtOutstanding = Number(debts.rows[0]?.outstanding ?? 0);
      const owing = await sql<{ members: string; cerezas: string }>`
        SELECT count(*) AS members, coalesce(sum(m.debt), 0) AS cerezas
          FROM members m
         WHERE m.is_test = false AND m.status <> 'deleted' AND m.debt > 0
           ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`}
      `.execute(trx);
      const net = Number(ledgerNet.rows[0]?.net ?? 0);
      const balancesLive = Number(balances.rows[0]?.live ?? 0);
      const balancesDeleted = Number(balances.rows[0]?.deleted ?? 0);

      return {
        scope,
        issued,
        issuedByKind,
        redeemed,
        redemptionRate,
        redeemerRate,
        heldNow: Number(held.rows[0]?.cerezas ?? 0),
        exposure,
        byReward,
        byDay: [...byDay.entries()].map(([date, day]) => ({ date, ...day })),
        balanceBands,
        reconciliation: {
          ledgerNet: net,
          balances: balancesLive + balancesDeleted,
          balancesLive,
          balancesDeleted,
          balanced: net === balancesLive + balancesDeleted,
          debt: { ledgerNet: debtLedger, outstanding: debtOutstanding, balanced: debtLedger === debtOutstanding },
        },
        outstandingDebt: { members: Number(owing.rows[0]?.members ?? 0), cerezas: Number(owing.rows[0]?.cerezas ?? 0) },
      };
    });
  });
}
