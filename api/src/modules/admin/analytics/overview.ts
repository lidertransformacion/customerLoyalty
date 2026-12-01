import { sql } from "kysely";

import { LOCKED_METRICS, type AdminOverviewResponse, type OverviewTotals } from "@/src/contract/api";
import { TICKET_MIN_SAMPLE } from "@/src/data/rules";

import type { Queryable } from "../../../db/tx";
import { addDaysToDate, programStart, resolveRange } from "../../../domain/analytics";
import { cellRange, loadCells, type AnalyticsCell } from "../summary";
import type { AdminRoutes } from "../shared";
import {
  accountsNow,
  activeByHomeStore,
  activeRatios,
  analyticsAnswer,
  assertStoreExists,
  DEFAULT_RANGE_DAYS,
  exposureNow,
  fidelityRatio,
  fidelityStat,
  previousPeriod,
  rangeQuery,
  scopeOf,
  storeRowIds,
  storesInOrder,
  sumActive,
} from "./common";

/**
 * `GET /admin/analytics/overview`: the dashboard's first screen (Resumen). Names nobody, so it
 * writes no audit row.
 *
 * `totals`, `byDay` and `byStore` come from the summary's own cells (`loadCells`), so the two
 * screens cannot disagree: the sum over days equals the total, and so does the sum over stores plus
 * the movements that have no store (a welcome, an adjustment, a hold that was let go, the sign-up
 * of a member without a home store). `purchasingMembers` and every ratio are not additive.
 */

type Accumulator = Omit<OverviewTotals, "redemptionCostCop"> & { redemptionCostCop: number; costMissing: number; byQr: number; byCedula: number };

const emptyAccumulator = (): Accumulator => ({
  signups: 0,
  purchases: 0,
  purchaseAmountCop: 0,
  cerezasIssued: 0,
  cerezasRedeemed: 0,
  redemptions: 0,
  redemptionValueCop: 0,
  redemptionCostCop: 0,
  costMissing: 0,
  reversals: 0,
  voids: 0,
  byQr: 0,
  byCedula: 0,
});

function addCell(target: Accumulator, cell: AnalyticsCell): void {
  target.signups += cell.signups;
  target.purchases += cell.identifiedPurchases;
  target.purchaseAmountCop += cell.purchaseAmountCop;
  target.cerezasIssued += cell.cerezasIssued;
  target.cerezasRedeemed += cell.cerezasRedeemed;
  target.redemptions += cell.redemptions;
  target.redemptionValueCop += cell.redemptionValueCop;
  target.redemptionCostCop += cell.redemptionCostCop;
  target.costMissing += cell.costMissing;
  target.reversals += cell.reversals;
  target.voids += cell.voids;
  target.byQr += cell.byQr;
  target.byCedula += cell.byCedula;
}

/** The additive totals of an accumulator. The cost is null while any hand-over in it has none. */
function totalsOf(acc: Accumulator): OverviewTotals {
  return {
    signups: acc.signups,
    purchases: acc.purchases,
    purchaseAmountCop: acc.purchaseAmountCop,
    cerezasIssued: acc.cerezasIssued,
    cerezasRedeemed: acc.cerezasRedeemed,
    redemptions: acc.redemptions,
    redemptionValueCop: acc.redemptionValueCop,
    redemptionCostCop: acc.costMissing > 0 ? null : acc.redemptionCostCop,
    reversals: acc.reversals,
    voids: acc.voids,
  };
}

/** Distinct members with a posted purchase in `[from, to]`: the total (key `null`) and per store. */
async function purchasingMembers(db: Queryable, from: string, to: string, storeId: string | null): Promise<Map<string | null, number>> {
  const result = await sql<{ store_id: string | null; total: number; members: string }>`
    SELECT p.store_id, GROUPING(p.store_id) AS total, count(DISTINCT p.member_id) AS members
      FROM purchases p JOIN members m ON m.id = p.member_id
     WHERE m.is_test = false AND p.status = 'posted'
       AND p.business_date BETWEEN ${from}::date AND ${to}::date
       ${storeId === null ? sql`` : sql`AND p.store_id = ${storeId}`}
     GROUP BY GROUPING SETS ((p.store_id), ())
  `.execute(db);
  const map = new Map<string | null, number>([[null, 0]]);
  for (const row of result.rows) map.set(Number(row.total) === 1 ? null : row.store_id, Number(row.members));
  return map;
}

async function ticket(db: Queryable, from: string, to: string, storeId: string | null): Promise<AdminOverviewResponse["ticket"]> {
  const result = await sql<{ n: string; average: string | null; median: number | null }>`
    SELECT count(*) AS n, avg(p.amount_cop) AS average,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY p.amount_cop) AS median
      FROM purchases p JOIN members m ON m.id = p.member_id
     WHERE m.is_test = false AND p.status = 'posted'
       AND p.business_date BETWEEN ${from}::date AND ${to}::date
       ${storeId === null ? sql`` : sql`AND p.store_id = ${storeId}`}
  `.execute(db);
  const row = result.rows[0];
  const purchases = Number(row?.n ?? 0);
  const shown = purchases >= TICKET_MIN_SAMPLE;
  return {
    averageCop: shown && row?.average != null ? Math.round(Number(row.average)) : null,
    medianCop: shown && row?.median != null ? Math.round(Number(row.median)) : null,
    purchases,
  };
}

export function registerOverviewRoute(routes: AdminRoutes): void {
  routes.handle("admin.overview", { query: rangeQuery }, async ({ query, ctx, now, request }) => {
    const range = resolveRange(query, now, DEFAULT_RANGE_DAYS);
    const { storeId, from, to } = range;

    return analyticsAnswer(ctx.db, request, "overview", async (trx): Promise<AdminOverviewResponse> => {
      await assertStoreExists(trx, storeId);
      const start = await programStart(trx);
      const scope = scopeOf(range, start, now);
      const days = scope.daysSinceStart;

      const cells = await loadCells(trx, cellRange(from, to, storeId));
      const buyers = await purchasingMembers(trx, from, to, storeId);
      const accounts = await accountsNow(trx, storeId);
      const { exposure } = await exposureNow(trx, accounts.outstanding);
      const fidelity = await fidelityStat(trx, to, storeId, days);
      const active = await activeByHomeStore(trx, to, storeId);
      const activeAll = activeRatios(sumActive(active.values()), days);
      const ticketStat = await ticket(trx, from, to, storeId);
      const stores = await storesInOrder(trx);

      // lay the cells out: the total, every day of the range, every store
      const total = emptyAccumulator();
      const byDay = new Map<string, Accumulator>();
      for (let date = from; date <= to; date = addDaysToDate(date, 1)) byDay.set(date, emptyAccumulator());
      const byStoreAcc = new Map<string, Accumulator>();
      for (const { date, storeId: cellStore, cell } of cells.values()) {
        addCell(total, cell);
        const day = byDay.get(date);
        if (day) addCell(day, cell);
        if (cellStore === null) continue;
        let storeAcc = byStoreAcc.get(cellStore);
        if (!storeAcc) {
          storeAcc = emptyAccumulator();
          byStoreAcc.set(cellStore, storeAcc);
        }
        addCell(storeAcc, cell);
      }

      const storeIds = storeRowIds(stores, storeId, [...byStoreAcc.keys(), ...fidelity.byStore.keys(), ...active.keys()]);
      const byStore: AdminOverviewResponse["byStore"] = storeIds.map((id) => {
        const acc = byStoreAcc.get(id) ?? emptyAccumulator();
        return {
          storeId: id,
          ...totalsOf(acc),
          byQr: acc.byQr,
          byCedula: acc.byCedula,
          purchasingMembers: buyers.get(id) ?? 0,
          fidelity: fidelityRatio(fidelity.byStore.get(id), days),
          active30: activeRatios(active.get(id), days).active30,
        };
      });

      // the previous period: the same number of days just before `from`, totals only
      const before = previousPeriod(range, start);
      let previous: AdminOverviewResponse["previous"] = null;
      if (before) {
        const previousCells = await loadCells(trx, cellRange(before.from, before.to, storeId));
        const acc = emptyAccumulator();
        for (const { cell } of previousCells.values()) addCell(acc, cell);
        const previousBuyers = await purchasingMembers(trx, before.from, before.to, storeId);
        previous = { ...totalsOf(acc), from: before.from, to: before.to, purchasingMembers: previousBuyers.get(null) ?? 0 };
      }

      return {
        scope,
        now: { members: accounts.members, membersCedulaSeen: accounts.cedulaSeen, exposure },
        totals: totalsOf(total),
        purchasingMembers: buyers.get(null) ?? 0,
        previous,
        fidelity: fidelity.stat,
        active30: activeAll.active30,
        active90: activeAll.active90,
        ticket: ticketStat,
        byDay: [...byDay.entries()].map(([date, acc]) => ({ date, ...totalsOf(acc) })),
        byStore,
        topUps: { status: "under_construction" },
        locked: [...LOCKED_METRICS],
      };
    });
  });
}
