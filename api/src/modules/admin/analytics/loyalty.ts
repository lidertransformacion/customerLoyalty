import { sql } from "kysely";

import type { AdminLoyaltyResponse, CohortRow, DurationStat, Ratio, RecencyBand } from "@/src/contract/api";
import {
  ACTIVE_WINDOW_DAYS,
  COHORT_MIN_SIZE,
  DURATION_MIN_SAMPLE,
  FIDELITY_ENTRY_DAYS,
  FIDELITY_RETURN_DAYS,
  FREQUENCY_MIN_MEMBERS,
  RECENCY_BAND_DAYS,
} from "@/src/data/rules";

import type { Queryable } from "../../../db/tx";
import { addDaysToDate, programStart, resolveRange } from "../../../domain/analytics";
import { BUSINESS_TZ } from "../../../lib/time";
import type { AdminRoutes } from "../shared";
import {
  activeByHomeStore,
  activeRatios,
  analyticsAnswer,
  asOfQuery,
  assertStoreExists,
  endOf,
  fidelityRatio,
  fidelityStat,
  scopeOf,
  storeRowIds,
  storesInOrder,
  sumActive,
} from "./common";

/**
 * `GET /admin/analytics/loyalty`: Fidelidad. As of `to` (default today); `scope.from` equals
 * `scope.to`. Names nobody, so it writes no audit row.
 *
 * - `fidelityByWeek`: the fidelity rate as of each of the last 12 Sundays up to `to` whose whole
 *   entry window (`[S−119, S−30]`) lies on or after the programme start, oldest first.
 * - `recency`: live members created on or before `to`, by days since their last visit day.
 * - `frequency`: purchases in the 30 days ending `to` (`[to−29, to]`), per purchasing member.
 * - Durations: live members created on or before `to`; a median is printed from 10 reached.
 * - `cohorts`: month of the first visit day, the last 6 months up to `to` that are not before the
 *   programme started; `retained[k−1]` = members of the cohort with a visit day in month +k,
 *   k = 1..5, null while month +k has not ended by `to` or the cohort is under 10.
 * With a store: fidelity and cohorts by the store of the first visit day; active rates, recency
 * and durations by home store; frequency by the store of the purchase.
 */

/** Sundays looked at for the weekly line. */
const FIDELITY_WEEKS = 12;
/** Cohort rows, and the months after each one. */
const COHORT_ROWS = 6;
const COHORT_COLUMNS = 5;

function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay();
}

/** The last `count` Sundays on or before `asOf`, oldest first, whose whole entry window starts on or after `start`. */
function fidelitySundays(asOf: string, start: string | null): string[] {
  if (start === null) return [];
  const lastSunday = addDaysToDate(asOf, -dayOfWeek(asOf));
  const sundays: string[] = [];
  for (let week = FIDELITY_WEEKS - 1; week >= 0; week -= 1) {
    const sunday = addDaysToDate(lastSunday, -7 * week);
    const entryFrom = addDaysToDate(sunday, -(FIDELITY_ENTRY_DAYS + FIDELITY_RETURN_DAYS - 1));
    if (entryFrom >= start) sundays.push(sunday);
  }
  return sundays;
}

async function fidelityByWeek(db: Queryable, sundays: string[], storeId: string | null, days: number): Promise<{ asOf: string; ratio: Ratio }[]> {
  if (sundays.length === 0) return [];
  const result = await sql<{ as_of: string; denominator: string; numerator: string }>`
    WITH firsts AS (
      SELECT DISTINCT ON (member_id) member_id, business_date AS f, first_store_id
        FROM analytics_visit_days ORDER BY member_id, business_date),
    weeks AS (SELECT unnest(${sundays}::date[]) AS t)
    SELECT to_char(w.t, 'YYYY-MM-DD') AS as_of,
           count(fi.member_id) AS denominator,
           count(fi.member_id) FILTER (WHERE EXISTS (
             SELECT 1 FROM analytics_visit_days d
              WHERE d.member_id = fi.member_id AND d.business_date > fi.f
                AND d.business_date <= fi.f + ${FIDELITY_RETURN_DAYS}::int AND d.business_date <= w.t)) AS numerator
      FROM weeks w
      LEFT JOIN firsts fi ON fi.f BETWEEN w.t - ${FIDELITY_ENTRY_DAYS + FIDELITY_RETURN_DAYS - 1}::int AND w.t - ${FIDELITY_RETURN_DAYS}::int
        ${storeId === null ? sql`` : sql`AND fi.first_store_id = ${storeId}`}
     GROUP BY w.t ORDER BY w.t
  `.execute(db);
  return result.rows.map((row) => ({
    asOf: row.as_of,
    ratio: fidelityRatio({ numerator: Number(row.numerator), denominator: Number(row.denominator) }, days),
  }));
}

async function recency(db: Queryable, asOf: string, storeId: string | null): Promise<Record<RecencyBand, number>> {
  const result = await sql<{ band: RecencyBand; members: string }>`
    SELECT CASE
             WHEN v.last_day IS NULL THEN 'never'
             WHEN ${asOf}::date - v.last_day <= ${RECENCY_BAND_DAYS.active}::int THEN 'active'
             WHEN ${asOf}::date - v.last_day <= ${RECENCY_BAND_DAYS.atRisk}::int THEN 'at_risk'
             WHEN ${asOf}::date - v.last_day <= ${RECENCY_BAND_DAYS.dormant}::int THEN 'dormant'
             ELSE 'lost'
           END AS band,
           count(*) AS members
      FROM members m
      LEFT JOIN (SELECT member_id, max(business_date) AS last_day FROM analytics_visit_days
                  WHERE business_date <= ${asOf}::date GROUP BY member_id) v ON v.member_id = m.id
     WHERE m.is_test = false AND m.status <> 'deleted'
       AND timezone(${BUSINESS_TZ}, m.created_at)::date <= ${asOf}::date
       ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`}
     GROUP BY 1
  `.execute(db);
  const bands: Record<RecencyBand, number> = { active: 0, at_risk: 0, dormant: 0, lost: 0, never: 0 };
  for (const row of result.rows) bands[row.band] = Number(row.members);
  return bands;
}

async function frequency(db: Queryable, from: string, to: string, storeId: string | null): Promise<AdminLoyaltyResponse["frequency"]> {
  const result = await sql<{ members: string; purchases: string | null; median: number | null }>`
    SELECT count(*) AS members, sum(n) AS purchases, percentile_cont(0.5) WITHIN GROUP (ORDER BY n) AS median
      FROM (SELECT p.member_id, count(*) AS n
              FROM purchases p JOIN members m ON m.id = p.member_id
             WHERE m.is_test = false AND p.status = 'posted'
               AND p.business_date BETWEEN ${from}::date AND ${to}::date
               ${storeId === null ? sql`` : sql`AND p.store_id = ${storeId}`}
             GROUP BY p.member_id) x
  `.execute(db);
  const row = result.rows[0];
  const members = Number(row?.members ?? 0);
  const shown = members >= FREQUENCY_MIN_MEMBERS;
  return {
    purchasesPerMember: shown ? Number(row?.purchases ?? 0) / members : null,
    medianPurchases: shown && row?.median != null ? Number(row.median) : null,
    purchasingMembers: members,
  };
}

function duration(median: number | null, reached: number, notYet: number): DurationStat {
  const sufficient = reached >= DURATION_MIN_SAMPLE;
  return { medianDays: sufficient && median !== null ? Number(median) : null, reached, notYet, sufficient };
}

async function durations(db: Queryable, asOf: string, storeId: string | null): Promise<Pick<AdminLoyaltyResponse, "firstPurchase" | "secondVisit" | "firstRedemption">> {
  const result = await sql<{
    members: string;
    first_reached: string;
    first_median: number | null;
    second_reached: string;
    second_median: number | null;
    redeemed: string;
    redemption_median: number | null;
  }>`
    WITH live AS (
      SELECT m.id, timezone(${BUSINESS_TZ}, m.created_at)::date AS joined
        FROM members m
       WHERE m.is_test = false AND m.status <> 'deleted'
         AND timezone(${BUSINESS_TZ}, m.created_at)::date <= ${asOf}::date
         ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`}),
    visits AS (
      SELECT member_id, business_date, row_number() OVER (PARTITION BY member_id ORDER BY business_date) AS rn
        FROM analytics_visit_days WHERE business_date <= ${asOf}::date),
    first_redemption AS (
      SELECT r.member_id, min(timezone(${BUSINESS_TZ}, r.consumed_at)::date) AS day
        FROM redemptions r
       WHERE r.status = 'consumed' AND r.voided_at IS NULL AND r.consumed_at < ${endOf(asOf)}
       GROUP BY r.member_id)
    SELECT count(*) AS members,
           count(v1.member_id) AS first_reached,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY v1.business_date - live.joined) AS first_median,
           count(v2.member_id) AS second_reached,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY v2.business_date - v1.business_date) AS second_median,
           count(fr.member_id) AS redeemed,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY fr.day - live.joined) AS redemption_median
      FROM live
      LEFT JOIN visits v1 ON v1.member_id = live.id AND v1.rn = 1
      LEFT JOIN visits v2 ON v2.member_id = live.id AND v2.rn = 2
      LEFT JOIN first_redemption fr ON fr.member_id = live.id
  `.execute(db);
  const row = result.rows[0];
  const members = Number(row?.members ?? 0);
  const firstReached = Number(row?.first_reached ?? 0);
  const secondReached = Number(row?.second_reached ?? 0);
  const redeemed = Number(row?.redeemed ?? 0);
  return {
    firstPurchase: duration(row?.first_median ?? null, firstReached, members - firstReached),
    // not yet: came once and not again
    secondVisit: duration(row?.second_median ?? null, secondReached, firstReached - secondReached),
    firstRedemption: duration(row?.redemption_median ?? null, redeemed, members - redeemed),
  };
}

/** `YYYY-MM` plus `months` calendar months. */
function addMonths(month: string, months: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (mon - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The last day of a `YYYY-MM` month. */
function lastDayOf(month: string): string {
  return addDaysToDate(`${addMonths(month, 1)}-01`, -1);
}

async function cohorts(db: Queryable, asOf: string, start: string | null, storeId: string | null): Promise<CohortRow[]> {
  if (start === null) return [];
  const lastMonth = asOf.slice(0, 7);
  const firstMonth = [addMonths(lastMonth, -(COHORT_ROWS - 1)), start.slice(0, 7)].sort().at(-1) ?? lastMonth;
  const months: string[] = [];
  for (let month = firstMonth; month <= lastMonth; month = addMonths(month, 1)) months.push(month);

  const result = await sql<{ cohort: string; k: number; members: string }>`
    WITH firsts AS (
      SELECT member_id, min(business_date) AS f, (array_agg(first_store_id ORDER BY business_date))[1] AS first_store_id
        FROM analytics_visit_days WHERE business_date <= ${asOf}::date GROUP BY member_id),
    cohort AS (
      SELECT member_id, date_trunc('month', f)::date AS month FROM firsts
       WHERE f >= ${`${firstMonth}-01`}::date
       ${storeId === null ? sql`` : sql`AND first_store_id = ${storeId}`}),
    active AS (
      SELECT DISTINCT member_id, date_trunc('month', business_date)::date AS month
        FROM analytics_visit_days WHERE business_date <= ${asOf}::date)
    SELECT to_char(c.month, 'YYYY-MM') AS cohort,
           ((extract(year FROM a.month) - extract(year FROM c.month)) * 12 + extract(month FROM a.month) - extract(month FROM c.month))::int AS k,
           count(*) AS members
      FROM cohort c JOIN active a ON a.member_id = c.member_id AND a.month >= c.month
     GROUP BY 1, 2
  `.execute(db);
  const counts = new Map<string, number>();
  for (const row of result.rows) counts.set(`${row.cohort}|${row.k}`, Number(row.members));

  return months.map((month): CohortRow => {
    // k = 0 is the cohort itself: every member has a visit day in their first month
    const size = counts.get(`${month}|0`) ?? 0;
    const sufficient = size >= COHORT_MIN_SIZE;
    const retained: (number | null)[] = [];
    for (let k = 1; k <= COHORT_COLUMNS; k += 1) {
      const finished = lastDayOf(addMonths(month, k)) <= asOf;
      retained.push(sufficient && finished ? (counts.get(`${month}|${k}`) ?? 0) : null);
    }
    return { cohort: month, size, sufficient, retained };
  });
}

export function registerLoyaltyRoute(routes: AdminRoutes): void {
  routes.handle("admin.loyalty", { query: asOfQuery }, async ({ query, ctx, now, request }) => {
    const resolved = resolveRange({ ...(query.to === undefined ? {} : { to: query.to }), ...(query.storeId === undefined ? {} : { storeId: query.storeId }) }, now, 1);
    const { to, storeId } = resolved;

    return analyticsAnswer(ctx.db, request, "loyalty", async (trx): Promise<AdminLoyaltyResponse> => {
      await assertStoreExists(trx, storeId);
      const start = await programStart(trx);
      const scope = scopeOf({ from: to, to, storeId }, start, now);
      const days = scope.daysSinceStart;

      const fidelity = await fidelityStat(trx, to, storeId, days);
      const weekly = await fidelityByWeek(trx, fidelitySundays(to, start), storeId, days);
      const active = await activeByHomeStore(trx, to, storeId);
      const activeAll = activeRatios(sumActive(active.values()), days);
      const bands = await recency(trx, to, storeId);
      const freq = await frequency(trx, addDaysToDate(to, -(ACTIVE_WINDOW_DAYS - 1)), to, storeId);
      const times = await durations(trx, to, storeId);
      const cohortRows = await cohorts(trx, to, start, storeId);
      const stores = await storesInOrder(trx);

      const byStore = storeRowIds(stores, storeId, [...fidelity.byStore.keys(), ...active.keys()]).map((id) => ({
        storeId: id,
        fidelity: fidelityRatio(fidelity.byStore.get(id), days),
        ...activeRatios(active.get(id), days),
      }));

      return {
        scope,
        fidelity: fidelity.stat,
        fidelityByWeek: weekly,
        active30: activeAll.active30,
        active90: activeAll.active90,
        recency: bands,
        frequency: freq,
        ...times,
        cohorts: cohortRows,
        byStore,
      };
    });
  });
}
