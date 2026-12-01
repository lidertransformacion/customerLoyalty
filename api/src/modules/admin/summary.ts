import { sql } from "kysely";

import type { AdminSummaryQuery, AdminSummaryResponse, SummaryTotals } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import { staffRefs } from "../../domain/staff";
import { counterName } from "../../domain/views";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { BUSINESS_TZ, businessDate, endOfBusinessDate, startOfBusinessDate } from "../../lib/time";
import { z, zIsoDate, zStoreId } from "../../lib/validate";
import { auditOrigin, type AdminRoutes } from "./shared";

/**
 * The summary: the BI of day one. Sign-ups, identified purchases and their amount, cerezas issued
 * and redeemed, rewards handed over and reversals, as totals, by business day and by store.
 *
 * Every number is an aggregate computed by PostgreSQL (five grouped queries and one of totals);
 * this file only lays the cells out by day and by store. Test accounts are left out everywhere.
 *
 * WHAT EACH NUMBER IS
 *   signups              members created on that business date (Bogotá), whatever became of them
 *                        later; by store, the member's home store.
 *   identifiedPurchases  purchases that stand (`posted`), on the business date and at the store
 *   purchaseAmountCop    they were registered. `reversals` are the purchases of that same date
 *   reversals            that were reversed: identified + reversals = everything registered.
 *   cerezasIssued        the ledger, net: every movement that is not a redemption (welcome,
 *                        ticket, stamp bonus, adjustments either way, less what reversals took
 *                        back), on the date of the ledger row.
 *   cerezasRedeemed      the ledger, net: cerezas taken by holds less cerezas given back by
 *                        releases and expiries. What remains is what was handed over, plus any
 *                        reward waiting at the counter right now.
 *   redemptions          rewards handed over (`consumed`), on the date and at the store of the
 *                        hand-over. A hand-over that was voided afterwards does not count (0002).
 *
 * So, for any range, `cerezasIssued - cerezasRedeemed` is the sum of the ledger over that range,
 * and over the whole history it is the balance of every account: the books reconcile by
 * construction (`test/admin/summary.test.ts` checks it against the ledger row by row).
 *
 * BY STORE: a ledger row belongs to the store written on it (the ticket, its stamp, its reversal)
 * or, for a redemption, to the store that handed the reward over. Movements with no store (the
 * welcome, an adjustment, a hold that was released) are in the totals and in the days, and in no
 * store. The same holds for the sign-up of a member without a home store. With `?storeId=` every
 * number is that store's only.
 *
 * AS OF NOW: `members`, `membersCedulaSeen` and `cerezasOutstanding` describe the accounts that
 * exist today (deleted ones are gone and what they held is no longer owed). With `?storeId=`
 * they are the accounts whose home store is that one.
 */

/** The longest range one request may ask for. */
export const SUMMARY_MAX_DAYS = 366;
/** Default range: today and the six days before. */
const DEFAULT_DAYS = 7;
/** A cashier and a member with this many purchases in the range make the morning list. */
export const REPEAT_PAIR_MIN = 3;
const REPEAT_PAIR_LIMIT = 20;

const summaryQuery: z.ZodType<AdminSummaryQuery> = z.strictObject({
  from: zIsoDate.optional(),
  to: zIsoDate.optional(),
  storeId: zStoreId.optional(),
});

const DAY_MS = 86_400_000;

function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00.000Z`) / DAY_MS);
}

/** Calendar arithmetic on a `YYYY-MM-DD`: no clock, no time zone. */
function addCalendarDays(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

function emptyTotals(): SummaryTotals {
  return { signups: 0, identifiedPurchases: 0, purchaseAmountCop: 0, cerezasIssued: 0, cerezasRedeemed: 0, redemptions: 0, reversals: 0 };
}

type Cell = SummaryTotals & { byQr: number; byCedula: number };

const emptyCell = (): Cell => ({ ...emptyTotals(), byQr: 0, byCedula: 0 });

/**
 * One `(date, store)` cell as `loadCells` gives it: the summary's numbers plus what the dashboard
 * (`admin.overview`) adds. The summary reads only its own fields.
 *   redemptionValueCop  `sum(value_cop)` of the hand-overs that stand (not voided)
 *   redemptionCostCop   `sum(cost_cop)` of the same; `costMissing` counts those without a cost
 *   voids               hand-overs of that date and store that were voided later: dated, like a
 *                       reversal, by the day of the hand-over, so `redemptions + voids` is
 *                       everything handed over
 */
export type AnalyticsCell = Cell & { redemptionValueCop: number; redemptionCostCop: number; costMissing: number; voids: number };

const emptyAnalyticsCell = (): AnalyticsCell => ({ ...emptyCell(), redemptionValueCop: 0, redemptionCostCop: 0, costMissing: 0, voids: 0 });

function addInto(target: SummaryTotals, cell: SummaryTotals): void {
  target.signups += cell.signups;
  target.identifiedPurchases += cell.identifiedPurchases;
  target.purchaseAmountCop += cell.purchaseAmountCop;
  target.cerezasIssued += cell.cerezasIssued;
  target.cerezasRedeemed += cell.cerezasRedeemed;
  target.redemptions += cell.redemptions;
  target.reversals += cell.reversals;
}

/** The business date of an instant, computed by PostgreSQL exactly as `businessDate()` does it. */
function businessDay(column: string) {
  return sql<string>`to_char(timezone(${sql.lit(BUSINESS_TZ)}, ${sql.ref(column)}), 'YYYY-MM-DD')`;
}

export type CellRange = { from: string; to: string; start: Date; end: Date; storeId: string | null };
type Range = CellRange;

/** `[from, to]` in business dates (Bogotá), as `loadCells` needs it. */
export function cellRange(from: string, to: string, storeId: string | null): CellRange {
  return { from, to, start: startOfBusinessDate(from, BUSINESS_TZ), end: endOfBusinessDate(to, BUSINESS_TZ), storeId };
}

/**
 * One `(date, store)` cell per group of every grouped query, merged by key. A null store is "no store".
 * Shared with `admin.overview` (`analytics/overview.ts`). Rewards handed over and later voided are
 * not hand-overs here: they are counted apart, as `voids`.
 */
export async function loadCells(db: Queryable, range: Range): Promise<Map<string, { date: string; storeId: string | null; cell: AnalyticsCell }>> {
  const cells = new Map<string, { date: string; storeId: string | null; cell: AnalyticsCell }>();
  const cellOf = (date: string, storeId: string | null): AnalyticsCell => {
    const key = `${date}|${storeId ?? ""}`;
    let entry = cells.get(key);
    if (!entry) {
      entry = { date, storeId, cell: emptyAnalyticsCell() };
      cells.set(key, entry);
    }
    return entry.cell;
  };
  const { storeId } = range;

  // purchases: `business_date` is already the store's local date
  let purchases = db
    .selectFrom("purchases as p")
    .innerJoin("members as m", "m.id", "p.member_id")
    .select([
      "p.business_date as date",
      "p.store_id as store_id",
      sql<string>`count(*) filter (where p.status = 'posted')`.as("identified"),
      sql<string>`coalesce(sum(p.amount_cop) filter (where p.status = 'posted'), 0)`.as("amount"),
      sql<string>`count(*) filter (where p.status = 'reversed')`.as("reversals"),
      sql<string>`count(*) filter (where p.status = 'posted' and p.identified_by = 'qr')`.as("by_qr"),
      sql<string>`count(*) filter (where p.status = 'posted' and p.identified_by = 'cedula')`.as("by_cedula"),
    ])
    .where("m.is_test", "=", false)
    .where("p.business_date", ">=", range.from)
    .where("p.business_date", "<=", range.to);
  if (storeId) purchases = purchases.where("p.store_id", "=", storeId);

  // the ledger: a row belongs to its own store or, for a redemption, to where the reward was handed over
  const ledgerDay = businessDay("l.created_at");
  const ledgerStore = sql<string | null>`coalesce(l.store_id, r.consumed_store_id)`;
  let ledger = db
    .selectFrom("cereza_ledger as l")
    .innerJoin("members as m", "m.id", "l.member_id")
    .leftJoin("redemptions as r", "r.id", "l.redemption_id")
    .select([
      ledgerDay.as("date"),
      ledgerStore.as("store_id"),
      sql<string>`coalesce(sum(l.delta) filter (where l.kind not in ('redemption', 'redemption_release')), 0)`.as("issued"),
      sql<string>`coalesce(-sum(l.delta) filter (where l.kind in ('redemption', 'redemption_release')), 0)`.as("redeemed"),
    ])
    .where("m.is_test", "=", false)
    .where("l.created_at", ">=", range.start)
    .where("l.created_at", "<", range.end);
  if (storeId) ledger = ledger.where(ledgerStore, "=", storeId);

  const signupDay = businessDay("m.created_at");
  let signups = db
    .selectFrom("members as m")
    .select([signupDay.as("date"), "m.home_store_id as store_id", sql<string>`count(*)`.as("signups")])
    .where("m.is_test", "=", false)
    .where("m.created_at", ">=", range.start)
    .where("m.created_at", "<", range.end);
  if (storeId) signups = signups.where("m.home_store_id", "=", storeId);

  const handoverDay = businessDay("r.consumed_at");
  let handovers = db
    .selectFrom("redemptions as r")
    .innerJoin("members as m", "m.id", "r.member_id")
    .select([
      handoverDay.as("date"),
      "r.consumed_store_id as store_id",
      sql<string>`count(*) filter (where r.voided_at is null)`.as("redemptions"),
      sql<string>`coalesce(sum(r.value_cop) filter (where r.voided_at is null), 0)`.as("value"),
      sql<string>`coalesce(sum(r.cost_cop) filter (where r.voided_at is null), 0)`.as("cost"),
      sql<string>`count(*) filter (where r.voided_at is null and r.cost_cop is null)`.as("cost_missing"),
      sql<string>`count(*) filter (where r.voided_at is not null)`.as("voids"),
    ])
    .where("m.is_test", "=", false)
    .where("r.status", "=", "consumed")
    .where("r.consumed_at", ">=", range.start)
    .where("r.consumed_at", "<", range.end);
  if (storeId) handovers = handovers.where("r.consumed_store_id", "=", storeId);

  const [purchaseRows, ledgerRows, signupRows, handoverRows] = await Promise.all([
    purchases.groupBy(["p.business_date", "p.store_id"]).execute(),
    ledger.groupBy([ledgerDay, ledgerStore]).execute(),
    signups.groupBy([signupDay, "m.home_store_id"]).execute(),
    handovers.groupBy([handoverDay, "r.consumed_store_id"]).execute(),
  ]);

  for (const row of purchaseRows) {
    const cell = cellOf(row.date, row.store_id);
    cell.identifiedPurchases += Number(row.identified);
    cell.purchaseAmountCop += Number(row.amount);
    cell.reversals += Number(row.reversals);
    cell.byQr += Number(row.by_qr);
    cell.byCedula += Number(row.by_cedula);
  }
  for (const row of ledgerRows) {
    const cell = cellOf(row.date, row.store_id);
    cell.cerezasIssued += Number(row.issued);
    cell.cerezasRedeemed += Number(row.redeemed);
  }
  for (const row of signupRows) cellOf(row.date, row.store_id).signups += Number(row.signups);
  for (const row of handoverRows) {
    const cell = cellOf(row.date, row.store_id);
    cell.redemptions += Number(row.redemptions);
    cell.redemptionValueCop += Number(row.value);
    cell.redemptionCostCop += Number(row.cost);
    cell.costMissing += Number(row.cost_missing);
    cell.voids += Number(row.voids);
  }
  return cells;
}

/**
 * One cashier crediting the same member again and again in `[from, to]`: the morning list.
 * Shared by the summary and `admin.operations`.
 */
export async function loadRepeatPairs(db: Queryable, range: { from: string; to: string; storeId: string | null }): Promise<AdminSummaryResponse["repeatPairs"]> {
  let pairs = db
    .selectFrom("purchases as p")
    .innerJoin("members as m", "m.id", "p.member_id")
    .select(["p.staff_id as staff_id", "p.member_id as member_id", "m.name as member_name", sql<string>`count(*)`.as("purchases"), sql<string>`coalesce(sum(p.amount_cop), 0)`.as("amount")])
    .where("m.is_test", "=", false)
    .where("p.status", "=", "posted")
    .where("p.business_date", ">=", range.from)
    .where("p.business_date", "<=", range.to);
  if (range.storeId) pairs = pairs.where("p.store_id", "=", range.storeId);
  const rows = await pairs
    .groupBy(["p.staff_id", "p.member_id", "m.name"])
    .having(sql<boolean>`count(*) >= ${REPEAT_PAIR_MIN}`)
    .orderBy(sql`count(*)`, "desc")
    .orderBy(sql`sum(p.amount_cop)`, "desc")
    .orderBy("p.member_id")
    .limit(REPEAT_PAIR_LIMIT)
    .execute();
  const staffById = await staffRefs(db, rows.map((row) => row.staff_id));
  return rows.map((row) => ({
    staff: staffById.get(row.staff_id) ?? { id: row.staff_id, name: "" },
    memberId: row.member_id,
    memberFirstName: counterName(row.member_name).firstName,
    purchases: Number(row.purchases),
    amountCop: Number(row.amount),
  }));
}

export function registerSummaryRoutes(routes: AdminRoutes): void {
  routes.handle("admin.summary", { query: summaryQuery }, async ({ staff, query, ctx, now, request }) => {
    const to = query.to ?? businessDate(now, BUSINESS_TZ);
    const from = query.from ?? addCalendarDays(to, -(DEFAULT_DAYS - 1));
    if (from > to) throw apiError("validation_failed", { fields: { "query.from": "out_of_range" } });
    if (dayNumber(to) - dayNumber(from) + 1 > SUMMARY_MAX_DAYS) throw apiError("validation_failed", { fields: { "query.from": "out_of_range" } });
    const storeId = query.storeId ?? null;
    const range = cellRange(from, to, storeId);

    let accounts = ctx.db
      .selectFrom("members as m")
      .select([
        sql<string>`count(*)`.as("members"),
        sql<string>`count(*) filter (where m.verification_level >= 1)`.as("cedula_seen"),
        sql<string>`coalesce(sum(m.cerezas), 0)`.as("outstanding"),
      ])
      .where("m.is_test", "=", false)
      .where("m.status", "<>", "deleted");
    if (storeId) accounts = accounts.where("m.home_store_id", "=", storeId);

    const [cells, accountsRow, repeatPairs, stores] = await Promise.all([
      loadCells(ctx.db, range),
      accounts.executeTakeFirstOrThrow(),
      loadRepeatPairs(ctx.db, { from, to, storeId }),
      ctx.db.selectFrom("stores").select(["id", "active", "sort_order"]).orderBy("sort_order").orderBy("id").execute(),
    ]);

    // lay the cells out: every day of the range, and every house that is open or has something to show
    const totals = emptyTotals();
    const days = new Map<string, SummaryTotals>();
    for (let date = from; date <= to; date = addCalendarDays(date, 1)) days.set(date, emptyTotals());
    const byStoreCells = new Map<string, Cell>();
    for (const store of stores) {
      if (storeId ? store.id === storeId : store.active) byStoreCells.set(store.id, emptyCell());
    }
    for (const { date, storeId: cellStore, cell } of cells.values()) {
      addInto(totals, cell);
      const day = days.get(date);
      if (day) addInto(day, cell);
      if (cellStore === null) continue;
      let storeCell = byStoreCells.get(cellStore);
      if (!storeCell) {
        storeCell = emptyCell();
        byStoreCells.set(cellStore, storeCell);
      }
      addInto(storeCell, cell);
      storeCell.byQr += cell.byQr;
      storeCell.byCedula += cell.byCedula;
    }
    const order = new Map(stores.map((store, index) => [store.id, index]));
    const byStore = [...byStoreCells.entries()]
      .sort(([a], [b]) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b))
      .map(([id, cell]) => ({ storeId: id, ...cell }));

    const response: AdminSummaryResponse = {
      from,
      to,
      storeId,
      totals: {
        ...totals,
        members: Number(accountsRow.members),
        membersCedulaSeen: Number(accountsRow.cedula_seen),
        cerezasOutstanding: Number(accountsRow.outstanding),
      },
      byDay: [...days.entries()].map(([date, day]) => ({ date, ...day })),
      byStore,
      repeatPairs,
    };
    await audit(ctx.db, {
      ...auditOrigin(staff, request),
      action: "admin.summary_viewed",
      storeId,
      details: { from, to, storeId },
    });
    return response;
  });
}
