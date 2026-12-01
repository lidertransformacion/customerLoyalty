import { sql } from "kysely";

import {
  AGE_BANDS_FINE,
  AGE_BANDS_WIDE,
  type AgeBand,
  type DemographicBreakdown,
  type DemographicCell,
  type Gender,
  type InsufficientReason,
  type Ratio,
  TASTE_QUESTIONS,
  TASTE_QUIZ,
  isMultiChoice,
  type TasteAggregate,
  type TasteQuestion,
  type TasteQuestionAggregate,
} from "@/src/contract/api";
import { PERCENT_MIN_RESPONDENTS, SMALL_GROUP } from "@/src/data/rules";

import type { Db } from "../db/client";
import type { Trx } from "../db/tx";
import { apiError, pgCode } from "../lib/errors";
import { BUSINESS_TZ, businessDate } from "../lib/time";

/**
 * What every analytics answer of the panel shares: the range and its previous period, the
 * programme start, the one shape of a ratio, the suppression of small demographic groups, and the
 * one consistent, read-only snapshot all the queries of a screen run in.
 *
 * Business dates are Bogotá's (`BUSINESS_TZ`): every store of the pilot is there.
 */

/** The widest range the panel can ask for. */
export const ANALYTICS_MAX_RANGE_DAYS = 366;

/** How long one statement of an analytics answer may run before the answer is `503 unavailable`. */
export const ANALYTICS_STATEMENT_TIMEOUT = "5s";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STORE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;

/* ------------------------------------------------------------------ */
/* Dates                                                               */
/* ------------------------------------------------------------------ */

function dayNumber(date: string): number | null {
  const match = ISO_DATE.exec(date);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // 2026-02-30 is not a date: it must read back as itself
  return new Date(ms).toISOString().slice(0, 10) === date ? ms / 86_400_000 : null;
}

function fromDayNumber(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

/** `date` plus `days` calendar days (negative goes back). Throws on something that is not a date. */
export function addDaysToDate(date: string, days: number): string {
  const day = dayNumber(date);
  if (day === null) throw new Error(`Not a date: ${date}`);
  return fromDayNumber(day + days);
}

/** Calendar days from `from` to `to` (`to − from`; 0 for the same date). */
export function daysBetween(from: string, to: string): number {
  const a = dayNumber(from);
  const b = dayNumber(to);
  if (a === null || b === null) throw new Error(`Not a date: ${a === null ? from : to}`);
  return b - a;
}

/** `T − start + 1`: the days the programme has run up to `to`, both included. 0 before it starts or without a start. */
export function daysSinceStart(programStart: string | null, to: string): number {
  if (programStart === null) return 0;
  return Math.max(0, daysBetween(programStart, to) + 1);
}

/* ------------------------------------------------------------------ */
/* The range                                                           */
/* ------------------------------------------------------------------ */

export type AnalyticsRange = {
  from: string;
  to: string;
  storeId: string | null;
  /** Days in `[from, to]`, both included. */
  days: number;
  /** The same number of days just before `from`. The handler drops it when it starts before the programme did. */
  previous: { from: string; to: string };
  /** Today in Bogotá, at `now`. */
  today: string;
};

/**
 * The range of an analytics request: `to` defaults to today and is clamped to today when it is in
 * the future; `from` defaults to `defaultDays` days ending at `to`. Refuses (`400 validation_failed`)
 * a date that does not exist (`invalid`), `from` after `to` or a range over 366 days
 * (`out_of_range`, on `from`), and a malformed store id. Whether the store exists is the caller's.
 */
export function resolveRange(query: { from?: string; to?: string; storeId?: string }, now: Date, defaultDays: number): AnalyticsRange {
  if (!Number.isInteger(defaultDays) || defaultDays < 1 || defaultDays > ANALYTICS_MAX_RANGE_DAYS) throw new Error("defaultDays out of range");
  const today = businessDate(now, BUSINESS_TZ);
  const fields: Record<string, string> = {};
  if (query.from !== undefined && dayNumber(query.from) === null) fields.from = "invalid";
  if (query.to !== undefined && dayNumber(query.to) === null) fields.to = "invalid";
  const storeId = query.storeId === undefined || query.storeId === "" ? null : query.storeId;
  if (storeId !== null && !STORE_ID.test(storeId)) fields.storeId = "invalid";
  if (Object.keys(fields).length > 0) throw apiError("validation_failed", { fields });

  const to = query.to === undefined || daysBetween(today, query.to) > 0 ? today : query.to;
  const from = query.from ?? addDaysToDate(to, -(defaultDays - 1));
  const span = daysBetween(from, to);
  if (span < 0 || span + 1 > ANALYTICS_MAX_RANGE_DAYS) throw apiError("validation_failed", { fields: { from: "out_of_range" } });
  const days = span + 1;
  return {
    from,
    to,
    storeId,
    days,
    previous: { from: addDaysToDate(from, -days), to: addDaysToDate(from, -1) },
    today,
  };
}

/** Bogotá date of the first non-test member's sign-up (deleted ones included: they were there). Null before anyone. */
export async function programStart(db: Db | Trx): Promise<string | null> {
  const result = await sql<{ start: string | null }>`
    SELECT timezone(${BUSINESS_TZ}, min(created_at))::date AS start FROM members WHERE is_test = false
  `.execute(db);
  return result.rows[0]?.start ?? null;
}

/* ------------------------------------------------------------------ */
/* Ratios                                                              */
/* ------------------------------------------------------------------ */

export type RatioRule = {
  /** The denominator needed before a value is printed. */
  minBase?: number;
  /** The days of history (`daysSinceStart`) needed before a value is printed. */
  minDays?: number;
  /** The days of history there are. */
  days: number;
};

/**
 * The one shape of a ratio. The numerator counts a subset of the denominator, so a numerator above
 * it is a bug in the query and throws. `reason`, first that applies: `no_data` (nothing to count),
 * `short_history` (below `minDays`), `small_base` (below `minBase`). `programme_wide_only` is set by
 * the caller when a store is chosen for a ratio that has no store.
 */
export function ratio(numerator: number, denominator: number, rule: RatioRule): Ratio {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || numerator < 0 || denominator < 0) {
    throw new Error(`A ratio counts people or things: ${numerator} / ${denominator}`);
  }
  if (numerator > denominator) throw new Error(`A ratio's numerator counts a subset of its denominator: ${numerator} / ${denominator}`);
  let reason: InsufficientReason | null = null;
  if (denominator === 0) reason = "no_data";
  else if (rule.minDays !== undefined && rule.days < rule.minDays) reason = "short_history";
  else if (rule.minBase !== undefined && denominator < rule.minBase) reason = "small_base";
  const sufficient = reason === null;
  return { numerator, denominator, value: sufficient ? numerator / denominator : null, sufficient, reason };
}

/* ------------------------------------------------------------------ */
/* Demographics: a small group never leaves the server                 */
/* ------------------------------------------------------------------ */

/** 1 to 4 people: never shown on its own, and never left where a subtraction could find it. */
function isSmall(count: number): boolean {
  return count >= 1 && count < SMALL_GROUP;
}

function assertCounts(counts: number[], of: number): void {
  for (const count of [...counts, of]) {
    if (!Number.isInteger(count) || count < 0) throw new Error(`A demographic count is a whole number: ${count}`);
  }
}

/**
 * Gender of the live non-test members of the whole programme, made safe to print:
 * 1. If `non_binary` or `other` is 1–4, the two become one cell `other` (only `other` is sent).
 * 2. If that `other` is still 1–4, it is folded into `none`: `folded`, and it is in no other number.
 * 3. `respondents` = the answer cells left. It never includes a folded group.
 * 4. If `woman` or `man` is 1–4, nothing is shown: `sufficient` false, `cells` empty.
 * 5. Otherwise the cells are the answers plus `none` = `of − respondents`, and they add up to `of`.
 *    If `none` itself is 1–4 nothing is shown either, so no cell is ever 1–4.
 * 6. `percentages` from `PERCENT_MIN_RESPONDENTS` respondents.
 */
export function suppressGender(counts: Record<Gender, number>, of: number): DemographicBreakdown<Gender | "none"> {
  assertCounts(Object.values(counts), of);
  const woman = counts.woman;
  const man = counts.man;
  let nonBinary = counts.non_binary;
  let other = counts.other;
  const merged = isSmall(nonBinary) || isSmall(other);
  if (merged) {
    other += nonBinary;
    nonBinary = 0;
  }
  const folded = isSmall(other);
  if (folded) other = 0;
  const respondents = woman + man + nonBinary + other;
  if (respondents > of) throw new Error(`More answers (${respondents}) than members (${of})`);
  const none = of - respondents;
  const percentages = respondents >= PERCENT_MIN_RESPONDENTS;
  if (isSmall(woman) || isSmall(man) || isSmall(none)) {
    return { of, respondents, sufficient: false, percentages, folded, cells: [] };
  }
  const cells: DemographicCell<Gender | "none">[] = [
    { key: "woman", count: woman },
    { key: "man", count: man },
    ...(merged ? [] : [{ key: "non_binary" as const, count: nonBinary }]),
    { key: "other", count: other },
    { key: "none", count: none },
  ];
  return { of, respondents, sufficient: true, percentages, folded, cells };
}

function fineBand(age: number): (typeof AGE_BANDS_FINE)[number] {
  if (age < 25) return "18-24";
  if (age < 35) return "25-34";
  if (age < 45) return "35-44";
  if (age < 55) return "45-54";
  if (age < 65) return "55-64";
  return "65+";
}

function wideBand(age: number): (typeof AGE_BANDS_WIDE)[number] {
  if (age < 35) return "18-34";
  if (age < 55) return "35-54";
  return "55+";
}

/**
 * Age of the live non-test members of the whole programme, from their birth years, made safe to
 * print: the six fine bands; if any is 1–4, the three wide bands instead; if any of those is 1–4,
 * nothing is shown (`sufficient` false, `granularity` "wide"). Nothing is folded, so `respondents`
 * is the number of members with a birth year. `none` = `of − respondents`; when it is 1–4 nothing
 * is shown either. Age is `thisYear − year` (the birthday is not asked); under 18 counts as 18-24.
 */
export function suppressAge(
  birthYears: { year: number; members: number }[],
  of: number,
  thisYear: number,
): DemographicBreakdown<AgeBand | "none"> & { granularity: "fine" | "wide" } {
  assertCounts(birthYears.map((row) => row.members), of);
  const fine = new Map<AgeBand, number>(AGE_BANDS_FINE.map((band) => [band, 0]));
  const wide = new Map<AgeBand, number>(AGE_BANDS_WIDE.map((band) => [band, 0]));
  let respondents = 0;
  for (const { year, members } of birthYears) {
    const age = thisYear - year;
    fine.set(fineBand(age), (fine.get(fineBand(age)) ?? 0) + members);
    wide.set(wideBand(age), (wide.get(wideBand(age)) ?? 0) + members);
    respondents += members;
  }
  if (respondents > of) throw new Error(`More answers (${respondents}) than members (${of})`);
  const none = of - respondents;
  const percentages = respondents >= PERCENT_MIN_RESPONDENTS;
  const hidden = { of, respondents, sufficient: false, percentages, folded: false, cells: [], granularity: "wide" as const };
  if (isSmall(none)) return hidden;
  const fineSafe = [...fine.values()].every((count) => !isSmall(count));
  const bands = fineSafe ? fine : wide;
  if (!fineSafe && [...wide.values()].some(isSmall)) return hidden;
  const cells: DemographicCell<AgeBand | "none">[] = [...bands].map(([key, count]) => ({ key, count }));
  cells.push({ key: "none", count: none });
  return { of, respondents, sufficient: true, percentages, folded: false, cells, granularity: fineSafe ? "fine" : "wide" };
}

/* ------------------------------------------------------------------ */
/* Tastes: the quiz's answers, added up (schema 5)                     */
/* ------------------------------------------------------------------ */

/**
 * The answers of «Déjanos conocerte», made safe to print. Nothing here names anyone:
 * 1. Fewer than 5 members with any answer: nothing is shown (`sufficient` false).
 * 2. A question fewer than 5 answered is left out.
 * 3. An answer 1 to 4 members chose has `count` null («menos de 5») and is in no other number.
 * 4. A one-answer question's `respondents` is the sum of the cells shown, so a hidden group can never
 *    be found by subtraction (`folded` says one was left out); if that sum falls under 5, the
 *    question is left out. A multi-choice question's cells do not add up to anything, so its
 *    `respondents` is everyone who answered it.
 * Only the quiz's questions, in its order; the three of the first design are not shown.
 */
export function suppressTastes(input: {
  enabled: boolean;
  members: number;
  respondents: Partial<Record<TasteQuestion, number>>;
  counts: { question: TasteQuestion; answer: string; members: number }[];
}): TasteAggregate {
  assertCounts([...Object.values(input.respondents), ...input.counts.map((row) => row.members)], input.members);
  if (input.members < SMALL_GROUP) return { enabled: input.enabled, members: input.members, sufficient: false, questions: [] };
  const questions: TasteQuestionAggregate[] = [];
  for (const question of TASTE_QUIZ) {
    const answered = input.respondents[question] ?? 0;
    if (answered < SMALL_GROUP) continue;
    const multi = isMultiChoice(question);
    const counted = (TASTE_QUESTIONS[question] as readonly string[]).map((answer) => {
      const n = input.counts.find((row) => row.question === question && row.answer === answer)?.members ?? 0;
      return { answer, n, hidden: isSmall(n) };
    });
    const folded = counted.some((cell) => cell.hidden);
    const respondents = multi ? answered : counted.reduce((sum, cell) => sum + (cell.hidden ? 0 : cell.n), 0);
    if (respondents < SMALL_GROUP) continue;
    questions.push({
      question,
      multi,
      respondents,
      folded,
      cells: counted.map((cell) => (cell.hidden ? { answer: cell.answer, count: null, share: null } : { answer: cell.answer, count: cell.n, share: cell.n / respondents })),
    });
  }
  return { enabled: input.enabled, members: input.members, sufficient: true, questions };
}

/* ------------------------------------------------------------------ */
/* One consistent snapshot per answer                                  */
/* ------------------------------------------------------------------ */

/**
 * Runs every query of one analytics answer in one REPEATABLE READ, READ ONLY transaction, one after
 * another on its one connection, so the numbers of a screen agree with each other. A statement over
 * five seconds is `503 unavailable`. `tookMs` is the server time spent, for `scope.tookMs`.
 */
export async function withAnalyticsSnapshot<T>(db: Db, work: (trx: Trx) => Promise<T>): Promise<{ result: T; tookMs: number }> {
  const started = performance.now();
  try {
    const result = await db
      .transaction()
      .setIsolationLevel("repeatable read")
      .setAccessMode("read only")
      .execute(async (trx) => {
        await sql`SELECT set_config('statement_timeout', ${ANALYTICS_STATEMENT_TIMEOUT}, true)`.execute(trx);
        return work(trx);
      });
    return { result, tookMs: Math.round(performance.now() - started) };
  } catch (error) {
    if (pgCode(error) === "57014") throw apiError("unavailable", { retryAfter: 5, cause: error });
    throw error;
  }
}
