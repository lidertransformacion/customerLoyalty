import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import { FEEDBACK_COMMENT_MAX_LENGTH, FEEDBACK_RATING_MAX, FEEDBACK_RATING_MIN, cleanFeedbackComment, FEEDBACK_ALERT_MAX_RATING } from "@/src/data/rules";

import { raiseAlert } from "../../ai/service";
import { withMemberLock, withTransaction } from "../../db/tx";
import { attendAlert, feedbackDue, feedbackSubject, listAlerts } from "../../domain/feedback";
import { requestOrigin } from "../../http/auth";
import { moduleRoutes, type Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { zUuid } from "../../lib/validate";

/**
 * «¿Cómo estuvo?» (schema 6, flag `feedback`).
 *
 * - The member: `GET /me/feedback/due` names the newest delivered order or registered purchase
 *   they may still rate (the app decides whether to ask now, `web/src/core/feedback-prompt.ts`);
 *   `POST /me/feedback` stores 1–5 stars and an optional comment, or a skip. Append-only, once
 *   per visit. A rating of 1 or 2 raises an alert at once, by rule; a comment is queued for the
 *   AI layer (`ctx.ai.kick()`), never analysed inside the member's request.
 * - The store's leads (and the admin at a store): the store's alerts and «Marcar atendido».
 */

const createBody = z.strictObject({
  subject: z.enum(["order", "purchase"]),
  subjectId: zUuid,
  rating: z.number().int().min(FEEDBACK_RATING_MIN).max(FEEDBACK_RATING_MAX).nullable(),
  comment: z.string().max(FEEDBACK_COMMENT_MAX_LENGTH * 2).nullable().optional(),
});

const alertsQuery = z.strictObject({ status: z.enum(["open", "all"]).optional() });
const idParam = z.strictObject({ id: zUuid });

const due: Handler<"feedback.due"> = async ({ member, ctx, now }) => ({ due: await feedbackDue(ctx.db, member.id, now) });

const create: Handler<"feedback.create"> = async ({ member, body, ctx, now }) => {
  const comment = body.rating === null ? null : cleanFeedbackComment(body.comment);
  if (body.rating === null && cleanFeedbackComment(body.comment) !== null) throw apiError("validation_failed", { fields: { comment: "unknown" } });
  if ((body.comment ?? "").trim().length > FEEDBACK_COMMENT_MAX_LENGTH) throw apiError("validation_failed", { fields: { comment: "too_long" } });

  const row = await withMemberLock(ctx.db, member.id, async (trx) => {
    const { storeId } = await feedbackSubject(trx, member.id, body.subject, body.subjectId, now);
    const already = await trx
      .selectFrom("feedback")
      .select("id")
      .where("member_id", "=", member.id)
      .where(body.subject === "order" ? "order_id" : "purchase_id", "=", body.subjectId)
      .executeTakeFirst();
    if (already) throw apiError("conflict", { details: { feedback: "already_answered" } });
    const saved = await trx
      .insertInto("feedback")
      .values({
        member_id: member.id,
        subject: body.subject,
        order_id: body.subject === "order" ? body.subjectId : null,
        purchase_id: body.subject === "purchase" ? body.subjectId : null,
        store_id: storeId,
        rating: body.rating,
        comment,
        created_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    // a 1 or 2 is enough for the store to look, comment or not, model or not
    if (saved.rating !== null && saved.rating <= FEEDBACK_ALERT_MAX_RATING) await raiseAlert(trx, saved, "low_rating", now);
    return saved;
  });

  // the comment waits for the AI layer's queue; the member's request never waits for it
  if (row.comment) ctx.ai.kick();

  return {
    feedback: {
      id: row.id,
      subject: row.subject,
      subjectId: body.subjectId,
      storeId: row.store_id,
      rating: row.rating,
      createdAt: row.created_at.toISOString(),
    },
  };
};

const storeAlerts: Handler<"feedback.storeAlerts"> = async ({ storeId, query, ctx, now }) => listAlerts(ctx.db, { storeId, status: query.status ?? "open", now });

const attendStoreAlert: Handler<"feedback.attendStoreAlert"> = async ({ staff, storeId, params, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const result = await attendAlert(trx, { id: params.id, staffId: staff.id, storeId, now });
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

export const feedbackModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "feedback");
  routes.handle("feedback.due", {}, due); // GET /me/feedback/due
  routes.handle("feedback.create", { body: createBody }, create); // POST /me/feedback
  routes.handle("feedback.storeAlerts", { query: alertsQuery }, storeAlerts); // GET /feedback/alerts
  routes.handle("feedback.attendStoreAlert", { params: idParam }, attendStoreAlert); // POST /feedback/alerts/:id/attend
};

export default feedbackModule;
