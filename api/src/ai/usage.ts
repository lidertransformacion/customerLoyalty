import { sql } from "kysely";

import type { AiUsageSummary } from "@/src/contract/api";

import type { Queryable } from "../db/tx";
import type { AiUsageOutcome, AiUsagePurpose } from "../db/types";
import { BUSINESS_TZ } from "../lib/time";
import type { TokenCounts } from "./claude";

/**
 * What the AI layer spent, counted from `ai_usage` (one append-only row per model call: tokens and
 * estimated dollars, never content), and the monthly budget (`AI_MONTHLY_BUDGET_USD`): once the
 * estimate for the calendar month in Bogotá reaches it, every AI path stops and the rules answer.
 */

export type UsageRecord = TokenCounts & {
  purpose: AiUsagePurpose;
  model: string;
  outcome: AiUsageOutcome;
  costUsd: number;
  requestRef?: string | null;
  at: Date;
};

export async function recordUsage(db: Queryable, record: UsageRecord): Promise<void> {
  await db
    .insertInto("ai_usage")
    .values({
      at: record.at,
      purpose: record.purpose,
      model: record.model.slice(0, 80),
      outcome: record.outcome,
      input_tokens: record.inputTokens,
      output_tokens: record.outputTokens,
      cache_write_tokens: record.cacheWriteTokens,
      cache_read_tokens: record.cacheReadTokens,
      cost_usd: record.costUsd,
      request_ref: record.requestRef ? record.requestRef.slice(0, 120) : null,
    })
    .execute();
}

/** `YYYY-MM` of the instant in Bogotá. */
export function businessMonth(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TZ, year: "numeric", month: "2-digit" }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

/** Estimated dollars spent this calendar month (Bogotá). */
export async function monthSpendUsd(db: Queryable, now: Date): Promise<number> {
  const month = businessMonth(now);
  const row = await sql<{ spent: string | null }>`
    SELECT coalesce(sum(cost_usd), 0)::text AS spent FROM ai_usage
    WHERE at >= (${`${month}-01`}::date::timestamp AT TIME ZONE ${BUSINESS_TZ})
  `.execute(db);
  return Number(row.rows[0]?.spent ?? 0);
}

export async function budgetSpent(db: Queryable, now: Date, budgetUsd: number): Promise<boolean> {
  return (await monthSpendUsd(db, now)) >= budgetUsd;
}

export async function usageSummary(db: Queryable, now: Date, budgetUsd: number): Promise<AiUsageSummary> {
  const month = businessMonth(now);
  const rows = await sql<{ purpose: AiUsagePurpose; calls: number; input: string; output: string; cache_read: string; cache_write: string; cost: string }>`
    SELECT purpose, count(*)::int AS calls, sum(input_tokens)::text AS input, sum(output_tokens)::text AS output,
           sum(cache_read_tokens)::text AS cache_read, sum(cache_write_tokens)::text AS cache_write, sum(cost_usd)::text AS cost
    FROM ai_usage
    WHERE at >= (${`${month}-01`}::date::timestamp AT TIME ZONE ${BUSINESS_TZ})
    GROUP BY purpose ORDER BY purpose
  `.execute(db);
  const summary: AiUsageSummary = {
    month,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    budgetUsd,
    stopped: false,
    byPurpose: [],
  };
  for (const row of rows.rows) {
    summary.calls += row.calls;
    summary.inputTokens += Number(row.input);
    summary.outputTokens += Number(row.output);
    summary.cacheReadTokens += Number(row.cache_read);
    summary.cacheWriteTokens += Number(row.cache_write);
    summary.costUsd += Number(row.cost);
    summary.byPurpose.push({ purpose: row.purpose, calls: row.calls, costUsd: Math.round(Number(row.cost) * 10_000) / 10_000 });
  }
  summary.costUsd = Math.round(summary.costUsd * 10_000) / 10_000;
  summary.stopped = summary.costUsd >= budgetUsd;
  return summary;
}
