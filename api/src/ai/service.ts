import { sql } from "kysely";

import type { AiRefreshOutcome } from "@/src/contract/api";
import type { FlagKey, Flags } from "@/src/contract/flags";

import type { Db } from "../db/client";
import { withMemberLock, withTransaction, type Queryable, type Trx } from "../db/tx";
import type { AiUsageOutcome, FeedbackAnalysisStatus, MemberAiProfileRow } from "../db/types";
import { hasConsent } from "../domain/views";
import { isApiError } from "../lib/errors";
import { BUSINESS_TZ, businessDate, type Clock } from "../lib/time";
import {
  AI_MODEL,
  answerText,
  ClaudeCallError,
  estimateCostUsd,
  realSleep,
  tokensOf,
  withRetry,
  type ClaudePort,
  type MessageBatchIndividualResponse,
  type TokenCounts,
} from "./claude";
import { loadSignalRows, parseProfile, profileBatchRequest, profileRequest, signalsEmpty, signalsHash, summariseSignals, type AiProfile, type Signals } from "./profile";
import { scrubComment } from "./scrub";
import { parseSentiment, sentimentRequest, type SentimentAnalysis } from "./sentiment";
import { budgetSpent, recordUsage } from "./usage";

/**
 * The AI layer of the API: the comment queue (sentiment), the members' AI profiles (picks), and the
 * nightly refresh through the Message Batches API. One instance per process (`ctx.ai`).
 *
 * Nothing here ever blocks a member's request: a new comment is queued (`kick`), and the job that
 * reads the queue runs beside the requests. Every path checks, in this order, its flag, the key,
 * the member's `personalisation` (for profiles), and the month's budget; any of them missing means
 * no call, and the rules answer (Home's picks from the quiz, alerts from low ratings).
 *
 * Background work runs in this process (`start`), every minute, each piece under a PostgreSQL
 * advisory lock so that only one task of the service does it at a time. Log lines carry the model,
 * the tokens and the estimated cost, never content.
 */

export type AiLog = {
  info: (object: Record<string, unknown>, message: string) => void;
  warn: (object: Record<string, unknown>, message: string) => void;
  error: (object: Record<string, unknown>, message: string) => void;
};

export type AiDeps = {
  db: Db;
  flags: { all: () => Promise<Flags> };
  claude: ClaudePort | null;
  budgetUsd: number;
  /** Run the background work (the queue and the nightly refresh) in this process. */
  jobs: boolean;
  clock: Clock;
  log: AiLog;
  /** Injected so tests do not wait for backoff. */
  sleep?: (ms: number) => Promise<void>;
};

export type RefreshResult = { outcome: AiRefreshOutcome; profile: MemberAiProfileRow | null };

export type BatchSubmitResult = { batchId: string | null; members: number; reason?: "locked" | "already_ran" | "flag_off" | "no_key" | "budget_spent" | "nothing_new" | "failed" };

export type AiService = {
  keyConfigured: boolean;
  /** Reads up to `limit` comments waiting for an analysis. Returns how many it handled. */
  drainFeedback: (limit?: number) => Promise<number>;
  /** Analyses one comment now (the queue's step; also the CLI's dry run when `store` is false). */
  analyseComment: (input: { rating: number | null; subject: "order" | "purchase"; comment: string }) => Promise<CommentAnalysis>;
  /** Asks the queue to run soon, without waiting for it. */
  kick: () => void;
  refreshMember: (memberId: string, options?: { force?: boolean }) => Promise<RefreshResult>;
  submitBatch: (kind: "nightly" | "manual", options?: { memberIds?: string[]; force?: boolean }) => Promise<BatchSubmitResult>;
  collectBatches: () => Promise<{ collected: number; pending: number }>;
  /** One run of the background work. */
  tick: () => Promise<void>;
  start: () => void;
  stop: () => Promise<void>;
};

export type CommentAnalysis =
  | { status: "done"; analysis: SentimentAnalysis; scrubbed: string; tokens: TokenCounts; costUsd: number; model: string }
  | { status: Exclude<FeedbackAnalysisStatus, "done">; note: string; scrubbed: string | null; tokens: TokenCounts | null; costUsd: number; model: string | null };

/** Advisory lock names (hashed by PostgreSQL). */
const LOCK_FEEDBACK = "brujula.ai.feedback";
const LOCK_BATCH = "brujula.ai.batch";
const LOCK_COLLECT = "brujula.ai.collect";

/** A failed analysis is tried again on the next runs, this many times in all. */
export const FEEDBACK_ATTEMPTS = 3;
/** Comments older than this are not sent any more. */
const FEEDBACK_QUEUE_DAYS = 7;
/** The nightly refresh starts in this window of the Bogotá clock. */
const NIGHTLY_FROM_HOUR = 3;
const NIGHTLY_TO_HOUR = 6;
const TICK_MS = 60_000;
/** At most this many members per nightly batch. */
const BATCH_MAX = 2000;

const NO_TOKENS: TokenCounts = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };

export async function tryAdvisoryLock(trx: Trx, name: string): Promise<boolean> {
  const result = await sql<{ ok: boolean }>`SELECT pg_try_advisory_xact_lock(hashtext(${name})) AS ok`.execute(trx);
  return result.rows[0]?.ok === true;
}

function hourInBogota(at: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TZ, hour: "numeric", hourCycle: "h23" }).format(at));
}

/** The alert an analysis calls for: `repair`, else `negative`, else none. */
export function alertReasonOf(analysis: SentimentAnalysis): "repair" | "negative" | null {
  if (analysis.urgency === "repair") return "repair";
  if (analysis.sentiment === "negative") return "negative";
  return null;
}

/** Raises (or sharpens to `repair`) the alert of a feedback. An attended alert keeps its attendance. */
export async function raiseAlert(db: Queryable, feedback: { id: string; member_id: string; store_id: string }, reason: "low_rating" | "negative" | "repair", at: Date): Promise<void> {
  await db
    .insertInto("feedback_alerts")
    .values({ feedback_id: feedback.id, member_id: feedback.member_id, store_id: feedback.store_id, reason, created_at: at })
    .onConflict((conflict) =>
      conflict.column("feedback_id").doUpdateSet({
        reason: sql`CASE WHEN excluded.reason = 'repair' THEN 'repair' ELSE feedback_alerts.reason END`,
      }),
    )
    .execute();
}

/** One result of a profile batch, read by its `custom_id` (the member id). */
export type BatchItemOutcome = {
  memberId: string | null;
  status: "ok" | "refused" | "invalid" | "max_tokens" | "errored" | "expired" | "canceled" | "unknown_member";
  profile: AiProfile | null;
  tokens: TokenCounts;
  model: string;
};

/** Maps one batch result to its member: only ids the batch was sent for, only a validated profile. Pure. */
export function mapBatchResult(result: MessageBatchIndividualResponse, expected: ReadonlySet<string>): BatchItemOutcome {
  const memberId = expected.has(result.custom_id) ? result.custom_id : null;
  if (!memberId) return { memberId: null, status: "unknown_member", profile: null, tokens: NO_TOKENS, model: AI_MODEL };
  const outcome = result.result;
  if (outcome.type !== "succeeded") return { memberId, status: outcome.type, profile: null, tokens: NO_TOKENS, model: AI_MODEL };
  const message = outcome.message;
  const tokens = tokensOf(message.usage);
  if (message.stop_reason === "refusal") return { memberId, status: "refused", profile: null, tokens, model: message.model };
  if (message.stop_reason === "max_tokens") return { memberId, status: "max_tokens", profile: null, tokens, model: message.model };
  const profile = parseProfile(answerText(message));
  return { memberId, status: profile ? "ok" : "invalid", profile, tokens, model: message.model };
}

export function createAiService(deps: AiDeps): AiService {
  const { db, claude, log } = deps;
  const sleep = deps.sleep ?? realSleep;
  const now = () => deps.clock();
  let timer: ReturnType<typeof setInterval> | null = null;
  let first: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let stopped = false;

  const flagOn = async (key: FlagKey) => (await deps.flags.all())[key];

  const record = async (purpose: "sentiment" | "profile" | "profile_batch", model: string, outcome: AiUsageOutcome, tokens: TokenCounts, requestRef: string | null, batch = false) => {
    const costUsd = estimateCostUsd(model, tokens, { batch });
    await recordUsage(db, { purpose, model, outcome, ...tokens, costUsd, requestRef, at: now() });
    // the one log line of a call: model, tokens and cost, never content
    log.info({ ai: purpose, model, outcome, ...tokens, costUsd }, "ai call");
    return costUsd;
  };

  /* ---------- sentiment ---------- */

  const analyseComment: AiService["analyseComment"] = async (input) => {
    if (!(await flagOn("ai_sentiment"))) return { status: "skipped", note: "flag_off", scrubbed: null, tokens: null, costUsd: 0, model: null };
    if (!claude) return { status: "skipped", note: "no_key", scrubbed: null, tokens: null, costUsd: 0, model: null };
    if (await budgetSpent(db, now(), deps.budgetUsd)) return { status: "skipped", note: "budget_spent", scrubbed: null, tokens: null, costUsd: 0, model: null };
    const scrubbed = scrubComment(input.comment).text;
    let message;
    try {
      message = await withRetry(() => claude.createMessage(sentimentRequest({ rating: input.rating, subject: input.subject, scrubbedComment: scrubbed })), { sleep });
    } catch (error) {
      const failure = error instanceof ClaudeCallError ? error.failure : "unknown";
      log.warn({ ai: "sentiment", model: AI_MODEL, failure }, "ai call failed");
      await record("sentiment", AI_MODEL, "error", NO_TOKENS, null);
      return { status: "failed", note: failure, scrubbed, tokens: null, costUsd: 0, model: AI_MODEL };
    }
    const tokens = tokensOf(message.usage);
    if (message.stop_reason === "refusal") {
      const costUsd = await record("sentiment", message.model, "refused", tokens, message.id);
      return { status: "refused", note: "refusal", scrubbed, tokens, costUsd, model: message.model };
    }
    if (message.stop_reason === "max_tokens") {
      const costUsd = await record("sentiment", message.model, "max_tokens", tokens, message.id);
      return { status: "invalid", note: "max_tokens", scrubbed, tokens, costUsd, model: message.model };
    }
    const analysis = parseSentiment(answerText(message));
    const costUsd = await record("sentiment", message.model, analysis ? "ok" : "invalid", tokens, message.id);
    if (!analysis) return { status: "invalid", note: "invalid_output", scrubbed, tokens, costUsd, model: message.model };
    return { status: "done", analysis, scrubbed, tokens, costUsd, model: message.model };
  };

  const drainFeedback: AiService["drainFeedback"] = async (limit = 10) =>
    withTransaction(db, async (trx) => {
      if (!(await tryAdvisoryLock(trx, LOCK_FEEDBACK))) return 0;
      const since = new Date(now().getTime() - FEEDBACK_QUEUE_DAYS * 86_400_000);
      const pending = await sql<{ id: string; member_id: string; store_id: string; subject: "order" | "purchase"; rating: number | null; comment: string }>`
        SELECT f.id, f.member_id, f.store_id, f.subject, f.rating, f.comment
        FROM feedback f
        WHERE f.comment IS NOT NULL AND f.created_at >= ${since}
          AND NOT EXISTS (SELECT 1 FROM feedback_analyses a WHERE a.feedback_id = f.id AND a.status <> 'failed')
          AND (SELECT count(*) FROM feedback_analyses a WHERE a.feedback_id = f.id AND a.status = 'failed') < ${FEEDBACK_ATTEMPTS}
        ORDER BY f.created_at
        LIMIT ${limit}
      `.execute(trx);
      for (const row of pending.rows) {
        const result = await analyseComment({ rating: row.rating, subject: row.subject, comment: row.comment });
        if (result.status === "done") {
          const { analysis } = result;
          await trx
            .insertInto("feedback_analyses")
            .values({
              feedback_id: row.id,
              status: "done",
              sentiment: analysis.sentiment,
              score: analysis.score,
              topics: analysis.topics,
              urgency: analysis.urgency,
              summary: analysis.summary,
              model: result.model,
              created_at: now(),
            })
            .execute();
          const reason = alertReasonOf(analysis);
          if (reason) await raiseAlert(trx, row, reason, now());
        } else {
          await trx
            .insertInto("feedback_analyses")
            .values({ feedback_id: row.id, status: result.status, note: result.note, model: result.model, created_at: now() })
            .execute();
        }
      }
      return pending.rows.length;
    });

  /* ---------- profiles ---------- */

  const saveProfile = async (memberId: string, profile: AiProfile, signals: Signals, meta: { model: string; via: "direct" | "batch"; tokens: TokenCounts; costUsd: number }) =>
    withMemberLock(db, memberId, async (trx): Promise<MemberAiProfileRow | null> => {
      // the permission is read again under the member's lock: a withdrawal that landed first wins
      if (!(await hasConsent(trx, memberId, "personalisation"))) return null;
      const values = {
        picks: JSON.stringify(profile.picks),
        summary: profile.summary,
        segments: profile.segments,
        signals_hash: signalsHash(signals),
        model: meta.model.slice(0, 80),
        via: meta.via,
        input_tokens: meta.tokens.inputTokens + meta.tokens.cacheReadTokens + meta.tokens.cacheWriteTokens,
        output_tokens: meta.tokens.outputTokens,
        cost_usd: meta.costUsd,
        generated_at: now(),
      };
      return trx
        .insertInto("member_ai_profiles")
        .values({ member_id: memberId, ...values })
        .onConflict((conflict) => conflict.column("member_id").doUpdateSet(values))
        .returningAll()
        .executeTakeFirstOrThrow();
    }).catch((error: unknown) => {
      // a member deleted in the meantime: nothing to keep
      if (isApiError(error) && error.code === "member_not_found") return null;
      throw error;
    });

  const refreshMember: AiService["refreshMember"] = async (memberId, options = {}) => {
    if (!(await flagOn("ai_recommendations"))) return { outcome: "flag_off", profile: null };
    if (!claude) return { outcome: "no_key", profile: null };
    if (!(await hasConsent(db, memberId, "personalisation"))) return { outcome: "no_consent", profile: null };
    if (await budgetSpent(db, now(), deps.budgetUsd)) return { outcome: "budget_spent", profile: null };
    const rows = await loadSignalRows(db, memberId, now());
    const signals = summariseSignals(rows, now());
    if (signalsEmpty(signals)) return { outcome: "no_signals", profile: null };
    if (!options.force) {
      const stored = await db.selectFrom("member_ai_profiles").select(["signals_hash"]).where("member_id", "=", memberId).executeTakeFirst();
      if (stored?.signals_hash === signalsHash(signals)) {
        return { outcome: "refreshed", profile: (await db.selectFrom("member_ai_profiles").selectAll().where("member_id", "=", memberId).executeTakeFirst()) ?? null };
      }
    }
    let message;
    try {
      message = await withRetry(() => claude.createMessage(profileRequest(signals)), { sleep });
    } catch (error) {
      const failure = error instanceof ClaudeCallError ? error.failure : "unknown";
      log.warn({ ai: "profile", model: AI_MODEL, failure }, "ai call failed");
      await record("profile", AI_MODEL, "error", NO_TOKENS, null);
      return { outcome: "failed", profile: null };
    }
    const tokens = tokensOf(message.usage);
    if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") {
      await record("profile", message.model, message.stop_reason === "refusal" ? "refused" : "max_tokens", tokens, message.id);
      return { outcome: "failed", profile: null };
    }
    const profile = parseProfile(answerText(message));
    const costUsd = await record("profile", message.model, profile ? "ok" : "invalid", tokens, message.id);
    if (!profile) return { outcome: "failed", profile: null };
    const saved = await saveProfile(memberId, profile, signals, { model: message.model, via: "direct", tokens, costUsd });
    return saved ? { outcome: "refreshed", profile: saved } : { outcome: "no_consent", profile: null };
  };

  /** Members who allow personalisation and did something since their profile was made (or have none). */
  const candidates = async (trx: Queryable, memberIds: string[] | undefined, force: boolean) => {
    let query = trx
      .selectFrom("members as m")
      .innerJoin("member_consents_current as c", (join) => join.onRef("c.member_id", "=", "m.id").on("c.purpose", "=", "personalisation").on("c.granted", "=", true))
      .leftJoin("member_ai_profiles as p", "p.member_id", "m.id")
      .select(["m.id", "p.generated_at", "p.signals_hash"])
      .where("m.status", "=", "active")
      .orderBy("m.id")
      .limit(BATCH_MAX);
    if (memberIds) query = query.where("m.id", "in", memberIds.length ? memberIds : ["00000000-0000-4000-8000-000000000000"]);
    const rows = await query.execute();
    const chosen: { memberId: string; signals: Signals }[] = [];
    for (const row of rows) {
      const signalRows = await loadSignalRows(trx, row.id, now());
      const signals = summariseSignals(signalRows, now());
      if (signalsEmpty(signals)) continue;
      if (!force && row.generated_at && (!signalRows.activityAt || signalRows.activityAt <= row.generated_at)) continue;
      if (!force && row.signals_hash === signalsHash(signals)) continue;
      chosen.push({ memberId: row.id, signals });
    }
    return chosen;
  };

  const submitBatch: AiService["submitBatch"] = async (kind, options = {}) => {
    if (!(await flagOn("ai_recommendations"))) return { batchId: null, members: 0, reason: "flag_off" };
    if (!claude) return { batchId: null, members: 0, reason: "no_key" };
    if (await budgetSpent(db, now(), deps.budgetUsd)) return { batchId: null, members: 0, reason: "budget_spent" };
    return withTransaction(db, async (trx): Promise<BatchSubmitResult> => {
      if (!(await tryAdvisoryLock(trx, LOCK_BATCH))) return { batchId: null, members: 0, reason: "locked" };
      const today = businessDate(now());
      if (kind === "nightly") {
        const ran = await trx.selectFrom("ai_batches").select("id").where("kind", "=", "nightly").where("business_date", "=", today).executeTakeFirst();
        if (ran) return { batchId: null, members: 0, reason: "already_ran" };
      }
      const chosen = await candidates(trx, options.memberIds, options.force === true);
      if (chosen.length === 0) return { batchId: null, members: 0, reason: "nothing_new" };
      let batch;
      try {
        batch = await withRetry(() => claude.createBatch({ requests: chosen.map(({ memberId, signals }) => profileBatchRequest(memberId, signals)) }), { sleep });
      } catch (error) {
        log.warn({ ai: "profile_batch", failure: error instanceof ClaudeCallError ? error.failure : "unknown" }, "ai batch not submitted");
        return { batchId: null, members: 0, reason: "failed" };
      }
      await trx
        .insertInto("ai_batches")
        .values({ id: batch.id, kind, business_date: today, members: chosen.map((item) => item.memberId), submitted_at: now() })
        .execute();
      log.info({ ai: "profile_batch", batchId: batch.id, members: chosen.length }, "ai batch submitted");
      return { batchId: batch.id, members: chosen.length };
    });
  };

  const collectBatches: AiService["collectBatches"] = async () => {
    const pending = await db.selectFrom("ai_batches").selectAll().where("status", "=", "submitted").orderBy("submitted_at").execute();
    if (pending.length === 0 || !claude) return { collected: 0, pending: pending.length };
    let collected = 0;
    for (const row of pending) {
      let status;
      try {
        status = await withRetry(() => claude.retrieveBatch(row.id), { sleep });
      } catch (error) {
        log.warn({ ai: "profile_batch", batchId: row.id, failure: error instanceof ClaudeCallError ? error.failure : "unknown" }, "ai batch not reachable");
        continue;
      }
      if (status.processing_status !== "ended") continue;
      const done = await withTransaction(db, async (trx) => {
        if (!(await tryAdvisoryLock(trx, LOCK_COLLECT))) return false;
        const still = await trx.selectFrom("ai_batches").select("status").where("id", "=", row.id).forUpdate().executeTakeFirst();
        if (still?.status !== "submitted") return false;
        const expected = new Set(row.members);
        let succeeded = 0;
        let errored = 0;
        for await (const result of claude.batchResults(row.id)) {
          const item = mapBatchResult(result, expected);
          if (!item.memberId) {
            errored += 1;
            continue;
          }
          const outcome: AiUsageOutcome = item.status === "ok" ? "ok" : item.status === "refused" ? "refused" : item.status === "max_tokens" ? "max_tokens" : item.status === "invalid" ? "invalid" : "error";
          const costUsd = await record("profile_batch", item.model, outcome, item.tokens, row.id, true);
          if (!item.profile) {
            errored += 1;
            continue;
          }
          const signals = summariseSignals(await loadSignalRows(db, item.memberId, now()), now());
          const saved = await saveProfile(item.memberId, item.profile, signals, { model: item.model, via: "batch", tokens: item.tokens, costUsd });
          if (saved) succeeded += 1;
        }
        await trx.updateTable("ai_batches").set({ status: "collected", collected_at: now(), succeeded, errored }).where("id", "=", row.id).execute();
        log.info({ ai: "profile_batch", batchId: row.id, succeeded, errored }, "ai batch collected");
        return true;
      });
      if (done) collected += 1;
    }
    return { collected, pending: pending.length - collected };
  };

  /* ---------- the background work ---------- */

  const runTick = async () => {
    try {
      await drainFeedback();
      const at = now();
      const hour = hourInBogota(at);
      if (claude && hour >= NIGHTLY_FROM_HOUR && hour < NIGHTLY_TO_HOUR && (await flagOn("ai_recommendations"))) {
        await submitBatch("nightly");
      }
      await collectBatches();
    } catch (error) {
      // never crash the API: the next tick tries again
      log.error({ err: error instanceof Error ? { type: error.name, message: error.message } : String(error) }, "ai job failed");
    }
  };

  const tick: AiService["tick"] = async () => {
    if (running) return running;
    running = runTick().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    keyConfigured: claude !== null,
    drainFeedback,
    analyseComment,
    kick: () => {
      if (!deps.jobs || stopped) return;
      setImmediate(() => {
        void drainFeedback().catch((error: unknown) => log.error({ err: error instanceof Error ? { type: error.name, message: error.message } : String(error) }, "ai queue failed"));
      });
    },
    refreshMember,
    submitBatch,
    collectBatches,
    tick,
    start: () => {
      if (!deps.jobs || timer) return;
      first = setTimeout(() => void tick(), 5_000);
      first.unref();
      timer = setInterval(() => void tick(), TICK_MS);
      timer.unref();
    },
    stop: async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      if (first) clearTimeout(first);
      timer = null;
      first = null;
      if (running) await running.catch(() => undefined);
    },
  };
}
