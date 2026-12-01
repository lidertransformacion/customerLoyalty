import type { FastifyRequest } from "fastify";
import { sql } from "kysely";

import type { AnalyticsAsOfQuery, AnalyticsRangeQuery, AnalyticsScope, FidelityStat, Ratio } from "@/src/contract/api";
import {
  ACTIVE_LONG_WINDOW_DAYS,
  ACTIVE_WINDOW_DAYS,
  FIDELITY_ENTRY_DAYS,
  FIDELITY_RETURN_DAYS,
  RATIO_MIN_BASE,
} from "@/src/data/rules";

import type { Db } from "../../../db/client";
import type { Queryable, Trx } from "../../../db/tx";
import { addDaysToDate, daysSinceStart, ratio, withAnalyticsSnapshot, type AnalyticsRange } from "../../../domain/analytics";
import { currentRewardValues, exposureOf } from "../../../domain/rewards";
import { apiError } from "../../../lib/errors";
import { BUSINESS_TZ, endOfBusinessDate } from "../../../lib/time";
import { z, zIsoDate, zStoreId } from "../../../lib/validate";

/**
 * What the five analytics views share: the query schemas, the scope, the one snapshot every query
 * of an answer runs in, and the statements more than one view prints (fidelity, the active rates,
 * the accounts as of now and the exposure).
 *
 * Global rules (design D, part 1.2): business dates are Bogotá's; test accounts are out of every
 * number; a purchase counts while `posted`; a redemption counts while `consumed` and not voided;
 * deleted members are out of every count of accounts but their purchases stay in the flows and in
 * the ratios built on visit days (`analytics_visit_days`, which keeps them).
 */

export const rangeQuery: z.ZodType<AnalyticsRangeQuery> = z.strictObject({
  from: zIsoDate.optional(),
  to: zIsoDate.optional(),
  storeId: zStoreId.optional(),
});

export const asOfQuery: z.ZodType<AnalyticsAsOfQuery> = z.strictObject({
  to: zIsoDate.optional(),
  storeId: zStoreId.optional(),
});

/** Default range of the range views: the last 30 days ending today. */
export const DEFAULT_RANGE_DAYS = 30;

/** The business date in SQL of an instant column. */
export function bogotaDate(column: string) {
  return sql<string>`timezone(${BUSINESS_TZ}, ${sql.ref(column)})::date`;
}

/** A store named in the filter must exist: `400 validation_failed { storeId: "invalid" }` otherwise. */
export async function assertStoreExists(db: Queryable, storeId: string | null): Promise<void> {
  if (storeId === null) return;
  const store = await db.selectFrom("stores").select("id").where("id", "=", storeId).executeTakeFirst();
  if (!store) throw apiError("validation_failed", { fields: { storeId: "invalid" } });
}

/** Stores in panel order, for the per-store rows. */
export function storesInOrder(db: Queryable) {
  return db.selectFrom("stores").select(["id", "active", "sort_order"]).orderBy("sort_order").orderBy("id").execute();
}

/**
 * The stores a per-store table lists: the chosen one, or every active store plus any other that
 * has something to show, in panel order.
 */
export function storeRowIds(stores: readonly { id: string; active: boolean }[], storeId: string | null, withData: Iterable<string | null>): string[] {
  if (storeId !== null) return [storeId];
  const wanted = new Set(stores.filter((store) => store.active).map((store) => store.id));
  for (const id of withData) if (id !== null) wanted.add(id);
  const order = new Map(stores.map((store, index) => [store.id, index]));
  return [...wanted].sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b));
}

export function scopeOf(range: { from: string; to: string; storeId: string | null }, start: string | null, now: Date): AnalyticsScope {
  return {
    from: range.from,
    to: range.to,
    storeId: range.storeId,
    programStart: start,
    daysSinceStart: daysSinceStart(start, range.to),
    generatedAt: now.toISOString(),
    tookMs: 0,
  };
}

/** The previous period of a range, or null when it starts before the programme did (or there is no programme yet). */
export function previousPeriod(range: AnalyticsRange, start: string | null): { from: string; to: string } | null {
  if (start === null || range.previous.from < start) return null;
  return range.previous;
}

/**
 * Runs one analytics answer in one read-only snapshot, puts the time it took in `scope.tookMs`,
 * and logs `{ view, tookMs }` (nothing else: no filter value, no person).
 */
export async function analyticsAnswer<T extends { scope: AnalyticsScope }>(db: Db, request: FastifyRequest, view: string, work: (trx: Trx) => Promise<T>): Promise<T> {
  const { result, tookMs } = await withAnalyticsSnapshot(db, work);
  result.scope.tookMs = tookMs;
  request.log.info({ view, tookMs }, "analytics answered");
  return result;
}

/** A ratio that has no store, asked with a store: printed nowhere, and said why. */
export function programmeWideOnly(value: Ratio): Ratio {
  return { ...value, value: null, sufficient: false, reason: "programme_wide_only" };
}

/* ------------------------------------------------------------------ */
/* Fidelity (D2)                                                       */
/* ------------------------------------------------------------------ */

type Counts = { numerator: number; denominator: number };

/**
 * The fixed-horizon return rate as of `T`, by the store of each member's first visit day: of the
 * members whose first visit day `f` falls in `[T−119, T−30]`, those with another visit day `d`,
 * `f < d ≤ f+30` (and `d ≤ T`). One row per first store; the programme is their sum, since every
 * member has exactly one first visit day.
 */
export async function fidelityByFirstStore(db: Queryable, asOf: string, storeId: string | null): Promise<Map<string, Counts>> {
  const lastEntry = FIDELITY_RETURN_DAYS;
  const firstEntry = FIDELITY_ENTRY_DAYS + FIDELITY_RETURN_DAYS - 1;
  const result = await sql<{ store_id: string; denominator: string; numerator: string }>`
    WITH firsts AS (
      SELECT DISTINCT ON (member_id) member_id, business_date AS f, first_store_id
        FROM analytics_visit_days WHERE business_date <= ${asOf}::date ORDER BY member_id, business_date)
    SELECT first_store_id AS store_id,
           count(*) AS denominator,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM analytics_visit_days d
              WHERE d.member_id = firsts.member_id AND d.business_date > firsts.f
                AND d.business_date <= firsts.f + ${FIDELITY_RETURN_DAYS}::int AND d.business_date <= ${asOf}::date)) AS numerator
      FROM firsts
     WHERE f BETWEEN ${asOf}::date - ${firstEntry}::int AND ${asOf}::date - ${lastEntry}::int
       ${storeId === null ? sql`` : sql`AND first_store_id = ${storeId}`}
     GROUP BY first_store_id
  `.execute(db);
  return new Map(result.rows.map((row) => [row.store_id, { numerator: Number(row.numerator), denominator: Number(row.denominator) }]));
}

function sumCounts(groups: Iterable<Counts>): Counts {
  let numerator = 0;
  let denominator = 0;
  for (const group of groups) {
    numerator += group.numerator;
    denominator += group.denominator;
  }
  return { numerator, denominator };
}

export function fidelityRatio(counts: Counts | undefined, days: number): Ratio {
  return ratioOf(counts ?? { numerator: 0, denominator: 0 }, { minBase: RATIO_MIN_BASE, days });
}

/** The headline of D2, with its dates and the all-time count printed while the rate is not there yet. */
export async function fidelityStat(db: Queryable, asOf: string, storeId: string | null, days: number): Promise<{ stat: FidelityStat; byStore: Map<string, Counts> }> {
  const byStore = await fidelityByFirstStore(db, asOf, storeId);
  const ever = await sql<{ denominator: string; numerator: string }>`
    SELECT count(*) AS denominator, count(*) FILTER (WHERE days >= 2) AS numerator
      FROM (SELECT member_id, count(*) AS days, (array_agg(first_store_id ORDER BY business_date))[1] AS first_store_id
              FROM analytics_visit_days WHERE business_date <= ${asOf}::date GROUP BY member_id) x
     ${storeId === null ? sql`` : sql`WHERE first_store_id = ${storeId}`}
  `.execute(db);
  const everRow = ever.rows[0];
  return {
    stat: {
      ratio: fidelityRatio(sumCounts(byStore.values()), days),
      entryFrom: addDaysToDate(asOf, -(FIDELITY_ENTRY_DAYS + FIDELITY_RETURN_DAYS - 1)),
      entryTo: addDaysToDate(asOf, -FIDELITY_RETURN_DAYS),
      returnDays: FIDELITY_RETURN_DAYS,
      returnedEver: { numerator: Number(everRow?.numerator ?? 0), denominator: Number(everRow?.denominator ?? 0) },
    },
    byStore,
  };
}

/* ------------------------------------------------------------------ */
/* Active rates                                                        */
/* ------------------------------------------------------------------ */

export type ActiveCounts = { denominator: number; active30: number; active90: number };

/**
 * Live non-test members created on or before `T`, by home store (null: none), and how many of
 * them have a visit day in `[T−29, T]` and in `[T−89, T]`. The programme is the sum of the rows.
 */
export async function activeByHomeStore(db: Queryable, asOf: string, storeId: string | null): Promise<Map<string | null, ActiveCounts>> {
  const result = await sql<{ store_id: string | null; denominator: string; active30: string; active90: string }>`
    SELECT m.home_store_id AS store_id,
           count(*) AS denominator,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM analytics_visit_days v WHERE v.member_id = m.id
             AND v.business_date BETWEEN ${asOf}::date - ${ACTIVE_WINDOW_DAYS - 1}::int AND ${asOf}::date)) AS active30,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM analytics_visit_days v WHERE v.member_id = m.id
             AND v.business_date BETWEEN ${asOf}::date - ${ACTIVE_LONG_WINDOW_DAYS - 1}::int AND ${asOf}::date)) AS active90
      FROM members m
     WHERE m.is_test = false AND m.status <> 'deleted'
       AND timezone(${BUSINESS_TZ}, m.created_at)::date <= ${asOf}::date
       ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`}
     GROUP BY m.home_store_id
  `.execute(db);
  return new Map(
    result.rows.map((row) => [row.store_id, { denominator: Number(row.denominator), active30: Number(row.active30), active90: Number(row.active90) }]),
  );
}

export function sumActive(groups: Iterable<ActiveCounts>): ActiveCounts {
  const total = { denominator: 0, active30: 0, active90: 0 };
  for (const group of groups) {
    total.denominator += group.denominator;
    total.active30 += group.active30;
    total.active90 += group.active90;
  }
  return total;
}

export function activeRatios(counts: ActiveCounts | undefined, days: number): { active30: Ratio; active90: Ratio } {
  const c = counts ?? { denominator: 0, active30: 0, active90: 0 };
  return {
    active30: ratioOf({ numerator: c.active30, denominator: c.denominator }, { minBase: RATIO_MIN_BASE, days }),
    active90: ratioOf({ numerator: c.active90, denominator: c.denominator }, { minBase: RATIO_MIN_BASE, minDays: ACTIVE_LONG_WINDOW_DAYS, days }),
  };
}

/* ------------------------------------------------------------------ */
/* Ratios                                                              */
/* ------------------------------------------------------------------ */

export function ratioOf(counts: Counts, rule: { minBase?: number; minDays?: number; days: number }): Ratio {
  return ratio(counts.numerator, counts.denominator, rule);
}

/* ------------------------------------------------------------------ */
/* Accounts now, and the exposure                                      */
/* ------------------------------------------------------------------ */

/** Live non-test accounts now (by home store when a store is chosen): how many, cedula seen, cerezas held. */
export async function accountsNow(db: Queryable, storeId: string | null): Promise<{ members: number; cedulaSeen: number; outstanding: number }> {
  let query = db
    .selectFrom("members as m")
    .select([
      sql<string>`count(*)`.as("members"),
      sql<string>`count(*) filter (where m.verification_level >= 1)`.as("cedula_seen"),
      sql<string>`coalesce(sum(m.cerezas), 0)`.as("outstanding"),
    ])
    .where("m.is_test", "=", false)
    .where("m.status", "<>", "deleted");
  if (storeId !== null) query = query.where("m.home_store_id", "=", storeId);
  const row = await query.executeTakeFirstOrThrow();
  return { members: Number(row.members), cedulaSeen: Number(row.cedula_seen), outstanding: Number(row.outstanding) };
}

/**
 * "Exposición máxima" of `outstanding` cerezas, with the observed peso value per cereza of every
 * delivered (not voided) redemption of the whole programme, all time (`exposureOf` prints it from
 * `OBSERVED_VALUE_MIN_REDEMPTIONS` of them).
 */
export async function exposureNow(db: Queryable, outstanding: number) {
  const values = await currentRewardValues(db);
  const observed = await db
    .selectFrom("redemptions as r")
    .innerJoin("members as m", "m.id", "r.member_id")
    .select([sql<string>`count(*)`.as("n"), sql<string>`coalesce(sum(r.value_cop), 0)`.as("value"), sql<string>`coalesce(sum(r.cost), 0)`.as("cerezas")])
    .where("m.is_test", "=", false)
    .where("r.status", "=", "consumed")
    .where("r.voided_at", "is", null)
    .executeTakeFirstOrThrow();
  return {
    values,
    exposure: exposureOf(outstanding, values, { valueCop: Number(observed.value), cerezas: Number(observed.cerezas), redemptions: Number(observed.n) }),
  };
}

/** The first instant after business date `date` (Bogotá). */
export function endOf(date: string): Date {
  return endOfBusinessDate(date, BUSINESS_TZ);
}
