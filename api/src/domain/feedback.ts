import { sql } from "kysely";

import type { FeedbackAlertReason, FeedbackAlertView, FeedbackAlertsResponse, FeedbackDue, FeedbackSentiment, FeedbackSubject, FeedbackUrgency } from "@/src/contract/api";
import { FEEDBACK_TOPICS, FEEDBACK_WINDOW_HOURS, type FeedbackTopic } from "@/src/data/rules";

import type { Queryable } from "../db/tx";
import { apiError } from "../lib/errors";

/**
 * «¿Cómo estuvo?» (schema 6), what the `feedback` and `insights` modules share: which visit the
 * member may still rate, and the alerts as the store's leads and the admin read them.
 */

/** One rating per visit: after any answer (or skip), nothing is asked for this long. */
export const FEEDBACK_VISIT_HOURS = 3;

/** The newest delivered order or registered purchase of the member, inside the window, not yet answered; null when none, or when the member answered in this visit. */
export async function feedbackDue(db: Queryable, memberId: string, now: Date): Promise<FeedbackDue | null> {
  const since = new Date(now.getTime() - FEEDBACK_WINDOW_HOURS * 3_600_000);
  const recent = await db
    .selectFrom("feedback")
    .select("id")
    .where("member_id", "=", memberId)
    .where("created_at", ">", new Date(now.getTime() - FEEDBACK_VISIT_HOURS * 3_600_000))
    .executeTakeFirst();
  if (recent) return null;
  const rows = await sql<{ subject: FeedbackSubject; id: string; store_id: string; store_name: string; at: Date }>`
    (SELECT 'order' AS subject, o.id, o.store_id, s.name AS store_name, o.delivered_at AS at
       FROM orders o JOIN stores s ON s.id = o.store_id
      WHERE o.member_id = ${memberId} AND o.status = 'delivered' AND o.delivered_at >= ${since}
        AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.member_id = o.member_id AND f.order_id = o.id))
    UNION ALL
    (SELECT 'purchase' AS subject, p.id, p.store_id, s.name AS store_name, p.created_at AS at
       FROM purchases p JOIN stores s ON s.id = p.store_id
      WHERE p.member_id = ${memberId} AND p.status = 'posted' AND p.created_at >= ${since}
        AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.member_id = p.member_id AND f.purchase_id = p.id))
    ORDER BY at DESC
    LIMIT 1
  `.execute(db);
  const row = rows.rows[0];
  return row ? { subject: row.subject, subjectId: row.id, storeId: row.store_id, storeName: row.store_name, at: row.at.toISOString() } : null;
}

/** The visit a member rates: theirs, delivered or standing, inside the window. Throws `404` or `409`. */
export async function feedbackSubject(db: Queryable, memberId: string, subject: FeedbackSubject, subjectId: string, now: Date): Promise<{ storeId: string }> {
  const since = new Date(now.getTime() - FEEDBACK_WINDOW_HOURS * 3_600_000);
  if (subject === "order") {
    const order = await db.selectFrom("orders").select(["store_id", "status", "delivered_at"]).where("id", "=", subjectId).where("member_id", "=", memberId).executeTakeFirst();
    if (!order) throw apiError("not_found");
    if (order.status !== "delivered" || !order.delivered_at) throw apiError("conflict", { details: { feedback: "not_delivered" } });
    if (order.delivered_at < since) throw apiError("conflict", { details: { feedback: "window_closed" } });
    return { storeId: order.store_id };
  }
  const purchase = await db.selectFrom("purchases").select(["store_id", "status", "created_at"]).where("id", "=", subjectId).where("member_id", "=", memberId).executeTakeFirst();
  if (!purchase) throw apiError("not_found");
  if (purchase.status !== "posted") throw apiError("conflict", { details: { feedback: "reversed" } });
  if (purchase.created_at < since) throw apiError("conflict", { details: { feedback: "window_closed" } });
  return { storeId: purchase.store_id };
}

const TOPICS: ReadonlySet<string> = new Set(FEEDBACK_TOPICS);

type AlertRow = {
  id: string;
  feedback_id: string;
  member_id: string;
  member_name: string | null;
  store_id: string;
  reason: FeedbackAlertReason;
  created_at: Date;
  attended_at: Date | null;
  attended_by: string | null;
  attended_by_name: string | null;
  subject: FeedbackSubject;
  rating: number | null;
  comment: string | null;
  sentiment: FeedbackSentiment | null;
  urgency: FeedbackUrgency | null;
  topics: string[] | null;
  summary: string | null;
};

function firstName(name: string | null): string {
  return (name ?? "").trim().split(/\s+/)[0] || "—";
}

function toView(row: AlertRow): FeedbackAlertView {
  return {
    id: row.id,
    feedbackId: row.feedback_id,
    memberId: row.member_id,
    memberFirstName: firstName(row.member_name),
    storeId: row.store_id,
    subject: row.subject,
    rating: row.rating,
    comment: row.comment,
    reason: row.reason,
    sentiment: row.sentiment,
    urgency: row.urgency,
    topics: (row.topics ?? []).filter((topic): topic is FeedbackTopic => TOPICS.has(topic)),
    summary: row.summary,
    createdAt: row.created_at.toISOString(),
    attendedAt: row.attended_at ? row.attended_at.toISOString() : null,
    attendedBy: row.attended_by ? { id: row.attended_by, name: row.attended_by_name ?? "—" } : null,
  };
}

function alertQuery(db: Queryable) {
  return db
    .selectFrom("feedback_alerts as a")
    .innerJoin("feedback as f", "f.id", "a.feedback_id")
    .innerJoin("members as m", "m.id", "a.member_id")
    .leftJoin("staff_users as s", "s.id", "a.attended_by")
    .select([
      "a.id",
      "a.feedback_id",
      "a.member_id",
      "m.name as member_name",
      "a.store_id",
      "a.reason",
      "a.created_at",
      "a.attended_at",
      "a.attended_by",
      "s.name as attended_by_name",
      "f.subject",
      "f.rating",
      "f.comment",
      sql<FeedbackSentiment | null>`(SELECT x.sentiment FROM feedback_analyses x WHERE x.feedback_id = a.feedback_id AND x.status = 'done' ORDER BY x.id DESC LIMIT 1)`.as("sentiment"),
      sql<FeedbackUrgency | null>`(SELECT x.urgency FROM feedback_analyses x WHERE x.feedback_id = a.feedback_id AND x.status = 'done' ORDER BY x.id DESC LIMIT 1)`.as("urgency"),
      sql<string[] | null>`(SELECT x.topics FROM feedback_analyses x WHERE x.feedback_id = a.feedback_id AND x.status = 'done' ORDER BY x.id DESC LIMIT 1)`.as("topics"),
      sql<string | null>`(SELECT x.summary FROM feedback_analyses x WHERE x.feedback_id = a.feedback_id AND x.status = 'done' ORDER BY x.id DESC LIMIT 1)`.as("summary"),
    ]);
}

/** Open alerts first (newest first), then attended ones of the last 30 days; at most 100. `storeId` null: every store. */
export async function listAlerts(db: Queryable, options: { storeId: string | null; status: "open" | "all"; now: Date }): Promise<FeedbackAlertsResponse> {
  let query = alertQuery(db);
  if (options.storeId) query = query.where("a.store_id", "=", options.storeId);
  if (options.status === "open") query = query.where("a.attended_at", "is", null);
  else query = query.where((eb) => eb.or([eb("a.attended_at", "is", null), eb("a.attended_at", ">=", new Date(options.now.getTime() - 30 * 86_400_000))]));
  const rows = (await query.orderBy(sql`a.attended_at IS NULL`, "desc").orderBy("a.created_at", "desc").limit(100).execute()) as AlertRow[];
  let open = db.selectFrom("feedback_alerts").select(sql<number>`count(*)::int`.as("n")).where("attended_at", "is", null);
  if (options.storeId) open = open.where("store_id", "=", options.storeId);
  const count = await open.executeTakeFirst();
  return { items: rows.map(toView), open: count?.n ?? 0 };
}

export async function alertView(db: Queryable, id: string): Promise<FeedbackAlertView | null> {
  const row = (await alertQuery(db).where("a.id", "=", id).executeTakeFirst()) as AlertRow | undefined;
  return row ? toView(row) : null;
}

/** «Marcar atendido». Twice is harmless. A lead only at their store (`404` elsewhere). Returns the alert and whether this call attended it. */
export async function attendAlert(db: Queryable, input: { id: string; staffId: string; storeId: string | null; now: Date }): Promise<{ alert: FeedbackAlertView; changed: boolean; storeId: string }> {
  const row = await db.selectFrom("feedback_alerts").select(["id", "store_id", "attended_at"]).where("id", "=", input.id).forUpdate().executeTakeFirst();
  if (!row || (input.storeId !== null && row.store_id !== input.storeId)) throw apiError("not_found");
  let changed = false;
  if (!row.attended_at) {
    await db.updateTable("feedback_alerts").set({ attended_at: input.now, attended_by: input.staffId }).where("id", "=", input.id).where("attended_at", "is", null).execute();
    changed = true;
  }
  const alert = await alertView(db, input.id);
  if (!alert) throw apiError("not_found");
  return { alert, changed, storeId: row.store_id };
}
