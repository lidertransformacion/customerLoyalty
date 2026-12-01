import type { FastifyPluginAsync } from "fastify";
import { sql } from "kysely";
import { z } from "zod";

import type { AdminInsightsResponse, AnalyticsRangeQuery, FeedbackSentiment, InsightItemRow, InsightSentimentBucket, InsightStoreSentiment } from "@/src/contract/api";
import { AI_PROFILE_FRESH_DAYS, FEEDBACK_TOPICS, type FeedbackTopic } from "@/src/data/rules";
import { tasteLineOf, tasteNameOf } from "@/src/data/taste";

import { usageSummary } from "../../ai/usage";
import { toAiProfileView } from "../../ai/views";
import { withTransaction, type Trx } from "../../db/tx";
import { attendAlert, listAlerts } from "../../domain/feedback";
import { programStart, resolveRange, daysSinceStart, withAnalyticsSnapshot } from "../../domain/analytics";
import { findMemberById } from "../../domain/members";
import { requestOrigin } from "../../http/auth";
import { moduleRoutes, type Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { BUSINESS_TZ, endOfBusinessDate, startOfBusinessDate } from "../../lib/time";
import { zIsoDate, zStoreId, zUuid } from "../../lib/validate";

/**
 * Insights (schema 6, admin only): what members order, look at and find in the menu's search;
 * how they rate their visits, over time and by store, and what their comments are about; the
 * open feedback alerts; and what the AI layer costs this month.
 *
 * Aggregates only, never a person: a line of the menu, a week or a store with fewer than
 * `MIN_GROUP` members (or ratings) behind it is shown without its number («menos de 5»), as the
 * demographics are. Test accounts are out of every number. The alerts list and «Recalcular ahora»
 * name members and are audited.
 */

/** Groups under this are hidden. */
export const MIN_GROUP = 5;
const TOP = 10;
const DEFAULT_DAYS = 30;

const rangeQuery: z.ZodType<AnalyticsRangeQuery> = z.strictObject({ from: zIsoDate.optional(), to: zIsoDate.optional(), storeId: zStoreId.optional() });
const alertsQuery = z.strictObject({ status: z.enum(["open", "all"]).optional() });
const idParam = z.strictObject({ id: zUuid });

type ItemMemberCount = { item_id: string; member_id: string; n: number };

/** Counts per line of the menu (sizes folded into their line), hidden under `MIN_GROUP` members. Pure. */
export function rankItems(rows: readonly ItemMemberCount[], top = TOP): InsightItemRow[] {
  const byLine = new Map<string, { count: number; members: Set<string> }>();
  for (const row of rows) {
    const id = tasteLineOf(row.item_id) ?? row.item_id;
    const entry = byLine.get(id) ?? { count: 0, members: new Set<string>() };
    entry.count += Number(row.n);
    entry.members.add(row.member_id);
    byLine.set(id, entry);
  }
  const visible: InsightItemRow[] = [];
  const hidden: InsightItemRow[] = [];
  for (const [itemId, entry] of byLine) {
    if (entry.members.size >= MIN_GROUP) visible.push({ itemId, name: tasteNameOf(itemId), count: entry.count, members: entry.members.size });
    else hidden.push({ itemId, name: tasteNameOf(itemId), count: null, members: null });
  }
  visible.sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.itemId.localeCompare(b.itemId));
  hidden.sort((a, b) => a.itemId.localeCompare(b.itemId));
  return [...visible, ...hidden].slice(0, top);
}

/** A sentiment group: its numbers only from `MIN_GROUP` ratings up. Pure. */
export function sentimentCells(ratings: number, sum: number, counts: Record<FeedbackSentiment, number>) {
  if (ratings < MIN_GROUP) return { ratings, average: null, positive: null, neutral: null, negative: null };
  return { ratings, average: Math.round((sum / ratings) * 10) / 10, positive: counts.positive, neutral: counts.neutral, negative: counts.negative };
}

async function compute(trx: Trx, range: { from: string; to: string; storeId: string | null }, now: Date) {
  const from = startOfBusinessDate(range.from);
  const to = endOfBusinessDate(range.to);
  const store = range.storeId;

  const ordered = await sql<ItemMemberCount>`
    SELECT l.item_id, o.member_id, sum(l.quantity)::int AS n
    FROM orders o JOIN order_lines l ON l.order_id = o.id JOIN members m ON m.id = o.member_id
    WHERE o.status <> 'cancelled' AND m.is_test = false AND o.created_at >= ${from} AND o.created_at <= ${to}
      AND (${store}::text IS NULL OR o.store_id = ${store})
    GROUP BY l.item_id, o.member_id
  `.execute(trx);

  const events = (type: string, extra = sql``) => sql<ItemMemberCount>`
    SELECT e.item_id, e.member_id, count(*)::int AS n
    FROM member_events e JOIN members m ON m.id = e.member_id
    WHERE e.type = ${type} AND e.item_id IS NOT NULL AND m.is_test = false
      AND e.occurred_at >= ${from} AND e.occurred_at <= ${to}
      AND (${store}::text IS NULL OR e.store_id = ${store}) ${extra}
    GROUP BY e.item_id, e.member_id
  `.execute(trx);
  const viewed = await events("item_view");
  const searched = await events("search", sql`AND coalesce(e.props->>'found', 'true') = 'true'`);
  const searches = await sql<{ total: number; without: number }>`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE e.props->>'found' = 'false' OR e.item_id IS NULL)::int AS without
    FROM member_events e JOIN members m ON m.id = e.member_id
    WHERE e.type = 'search' AND m.is_test = false AND e.occurred_at >= ${from} AND e.occurred_at <= ${to}
      AND (${store}::text IS NULL OR e.store_id = ${store})
  `.execute(trx);

  // every rating in the range, with the newest finished analysis of its comment
  const rated = await sql<{ store_id: string; week: string; rating: number; has_comment: boolean; sentiment: FeedbackSentiment | null; topics: string[] | null }>`
    SELECT f.store_id, to_char(date_trunc('week', timezone(${BUSINESS_TZ}, f.created_at))::date, 'YYYY-MM-DD') AS week, f.rating,
           (f.comment IS NOT NULL) AS has_comment, x.sentiment, x.topics
    FROM feedback f JOIN members m ON m.id = f.member_id
    LEFT JOIN LATERAL (SELECT a.sentiment, a.topics FROM feedback_analyses a WHERE a.feedback_id = f.id AND a.status = 'done' ORDER BY a.id DESC LIMIT 1) x ON true
    WHERE f.rating IS NOT NULL AND m.is_test = false AND f.created_at >= ${from} AND f.created_at <= ${to}
      AND (${store}::text IS NULL OR f.store_id = ${store})
  `.execute(trx);

  const alerts = await sql<{ open: number; total: number }>`
    SELECT count(*) FILTER (WHERE attended_at IS NULL)::int AS open,
           count(*) FILTER (WHERE created_at >= ${from} AND created_at <= ${to})::int AS total
    FROM feedback_alerts WHERE (${store}::text IS NULL OR store_id = ${store})
  `.execute(trx);

  const profiles = await sql<{ total: number; fresh: number }>`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE generated_at >= ${new Date(now.getTime() - AI_PROFILE_FRESH_DAYS * 86_400_000)})::int AS fresh
    FROM member_ai_profiles
  `.execute(trx);

  return { ordered: ordered.rows, viewed: viewed.rows, searched: searched.rows, searches: searches.rows[0], rated: rated.rows, alerts: alerts.rows[0], profiles: profiles.rows[0] };
}

const insights: Handler<"insights.get"> = async ({ query, ctx, now }) => {
  const range = resolveRange(query, now, DEFAULT_DAYS);
  if (range.storeId) {
    const exists = await ctx.db.selectFrom("stores").select("id").where("id", "=", range.storeId).executeTakeFirst();
    if (!exists) throw apiError("validation_failed", { fields: { storeId: "invalid" } });
  }
  const [{ result, tookMs }, start, flags, usage] = await Promise.all([
    withAnalyticsSnapshot(ctx.db, (trx) => compute(trx, range, now)),
    programStart(ctx.db),
    ctx.flags.all(),
    usageSummary(ctx.db, now, ctx.env.aiMonthlyBudgetUsd),
  ]);

  const empty = (): Record<FeedbackSentiment, number> => ({ positive: 0, neutral: 0, negative: 0 });
  const weeks = new Map<string, { n: number; sum: number; counts: Record<FeedbackSentiment, number> }>();
  const stores = new Map<string, { n: number; sum: number; counts: Record<FeedbackSentiment, number> }>();
  const topicCounts = new Map<FeedbackTopic, number>();
  let sum = 0;
  let withComment = 0;
  for (const row of result.rated) {
    sum += row.rating;
    if (row.has_comment) withComment += 1;
    for (const [map, key] of [[weeks, row.week], [stores, row.store_id]] as const) {
      const cell = map.get(key) ?? { n: 0, sum: 0, counts: empty() };
      cell.n += 1;
      cell.sum += row.rating;
      if (row.sentiment) cell.counts[row.sentiment] += 1;
      map.set(key, cell);
    }
    for (const topic of row.topics ?? []) {
      if ((FEEDBACK_TOPICS as readonly string[]).includes(topic)) topicCounts.set(topic as FeedbackTopic, (topicCounts.get(topic as FeedbackTopic) ?? 0) + 1);
    }
  }

  const sentimentByWeek: InsightSentimentBucket[] = [...weeks.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([week, cell]) => ({ week, ...sentimentCells(cell.n, cell.sum, cell.counts) }));
  const sentimentByStore: InsightStoreSentiment[] = [...stores.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([storeId, cell]) => ({ storeId, ...sentimentCells(cell.n, cell.sum, cell.counts) }));
  const topics = [...topicCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([topic, count]) => ({ topic, count: count >= MIN_GROUP ? count : null }));

  const response: AdminInsightsResponse = {
    scope: { from: range.from, to: range.to, storeId: range.storeId, programStart: start, daysSinceStart: daysSinceStart(start, range.to), generatedAt: now.toISOString(), tookMs },
    topOrdered: rankItems(result.ordered),
    topViewed: rankItems(result.viewed),
    topSearched: rankItems(result.searched),
    searches: { total: result.searches?.total ?? 0, withoutResults: result.searches?.without ?? 0 },
    ratings: { total: result.rated.length, average: result.rated.length >= MIN_GROUP ? Math.round((sum / result.rated.length) * 10) / 10 : null, withComment },
    sentimentByWeek,
    sentimentByStore,
    topics,
    alerts: { open: result.alerts?.open ?? 0, total: result.alerts?.total ?? 0 },
    ai: {
      keyConfigured: ctx.ai.keyConfigured,
      recommendations: flags.ai_recommendations,
      sentiment: flags.ai_sentiment,
      profiles: result.profiles?.total ?? 0,
      freshProfiles: result.profiles?.fresh ?? 0,
      usage,
    },
  };
  return response;
};

const alerts: Handler<"insights.alerts"> = async ({ staff, query, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const answer = await listAlerts(trx, { storeId: null, status: query.status ?? "open", now });
    // the list names members (first name and their comment): who looked is written down
    await audit(trx, {
      action: "admin.insights_viewed",
      actor: { type: "staff", id: staff.id, role: staff.role },
      ...requestOrigin(request),
      at: now,
      details: { view: "feedback_alerts", status: query.status ?? "open", alertIds: answer.items.map((item) => item.id).slice(0, 100) },
    });
    return answer;
  });

const attend: Handler<"insights.attendAlert"> = async ({ staff, params, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const result = await attendAlert(trx, { id: params.id, staffId: staff.id, storeId: null, now });
    if (result.changed) {
      await audit(trx, {
        action: "feedback.alert_attended",
        actor: { type: "staff", id: staff.id, role: staff.role },
        target: { type: "feedback_alert", id: params.id },
        storeId: result.storeId,
        ...requestOrigin(request),
        at: now,
        details: { memberId: result.alert.memberId, reason: result.alert.reason },
      });
    }
    return { alert: result.alert };
  });

const refreshMember: Handler<"insights.refreshMember"> = async ({ staff, params, ctx, now, request }) => {
  const member = await findMemberById(ctx.db, params.id);
  if (!member) throw apiError("not_found");
  const result = await ctx.ai.refreshMember(member.id, { force: true });
  await audit(ctx.db, {
    action: "ai.profile_refreshed",
    actor: { type: "staff", id: staff.id, role: staff.role },
    target: { type: "member", id: member.id },
    ...requestOrigin(request),
    at: now,
    details: { outcome: result.outcome },
  });
  const stored = result.profile ?? (await ctx.db.selectFrom("member_ai_profiles").selectAll().where("member_id", "=", member.id).executeTakeFirst()) ?? null;
  return { outcome: result.outcome, profile: stored ? toAiProfileView(stored, ctx.clock()) : null };
};

export const insightsModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "insights");
  routes.handle("insights.get", { query: rangeQuery }, insights); // GET /admin/insights
  routes.handle("insights.alerts", { query: alertsQuery }, alerts); // GET /admin/feedback/alerts
  routes.handle("insights.attendAlert", { params: idParam }, attend); // POST /admin/feedback/alerts/:id/attend
  routes.handle("insights.refreshMember", { params: idParam }, refreshMember); // POST /admin/members/:id/ai-profile
};

export default insightsModule;
