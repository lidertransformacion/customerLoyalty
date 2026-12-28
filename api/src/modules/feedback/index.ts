import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import type { ProductRatingView } from "@/src/contract/api";

import {
  FEEDBACK_ALERT_MAX_RATING,
  FEEDBACK_COMMENT_MAX_LENGTH,
  FEEDBACK_RATING_MAX,
  FEEDBACK_RATING_MIN,
  ORDER_ITEM_ID_PATTERN,
  PRODUCT_RATING_MAX_PER_DAY,
  cleanFeedbackComment,
} from "@/src/data/rules";

import { raiseAlert } from "../../ai/service";
import { withMemberLock, withTransaction } from "../../db/tx";
import type { ProductRatingRow } from "../../db/types";
import { attendAlert, feedbackDue, feedbackSubject, listAlerts } from "../../domain/feedback";
import { requestOrigin } from "../../http/auth";
import { moduleRoutes, type Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { addHours } from "../../lib/time";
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
 * - Schema 17, «Califica nuestros productos»: `POST /me/product-ratings` stores 1–5 stars (and a
 *   word) for a product of the menu, append-only; `GET /me/product-ratings` is the member's newest
 *   rating of each product. Never an alert, never the AI layer, never the comment in a log.
 */

const createBody = z.strictObject({
  subject: z.enum(["order", "purchase"]),
  subjectId: zUuid,
  rating: z.number().int().min(FEEDBACK_RATING_MIN).max(FEEDBACK_RATING_MAX).nullable(),
  comment: z.string().max(FEEDBACK_COMMENT_MAX_LENGTH * 2).nullable().optional(),
});

const rateProductBody = z.strictObject({
  itemId: z.string().regex(ORDER_ITEM_ID_PATTERN),
  rating: z.number().int().min(FEEDBACK_RATING_MIN).max(FEEDBACK_RATING_MAX),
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

function productRatingView(row: ProductRatingRow): ProductRatingView {
  return { id: row.id, itemId: row.item_id, rating: row.rating, comment: row.comment, createdAt: row.created_at.toISOString() };
}

const rateProduct: Handler<"feedback.rateProduct"> = async ({ member, body, ctx, now, request }) => {
  if ((body.comment ?? "").trim().length > FEEDBACK_COMMENT_MAX_LENGTH) throw apiError("validation_failed", { fields: { comment: "too_long" } });
  const comment = cleanFeedbackComment(body.comment);

  const row = await withMemberLock(ctx.db, member.id, async (trx) => {
    const dayAgo = addHours(now, -24);
    const recent = await trx
      .selectFrom("product_ratings")
      .select("created_at")
      .where("member_id", "=", member.id)
      .where("created_at", ">", dayAgo)
      .orderBy("created_at", "asc")
      .execute();
    if (recent.length >= PRODUCT_RATING_MAX_PER_DAY) {
      const oldest = recent[recent.length - PRODUCT_RATING_MAX_PER_DAY]!.created_at;
      const retryAfter = Math.max(1, Math.ceil((addHours(oldest, 24).getTime() - now.getTime()) / 1000));
      throw apiError("rate_limited", { message: "Too many products rated today.", retryAfter });
    }
    const saved = await trx
      .insertInto("product_ratings")
      .values({ member_id: member.id, item_id: body.itemId, rating: body.rating, comment, created_at: now })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, {
      action: "member.product_rated",
      actor: { type: "member", id: member.id },
      target: { type: "product_rating", id: saved.id },
      ...requestOrigin(request),
      at: now,
      details: { itemId: saved.item_id, rating: saved.rating },
    });
    return saved;
  });

  return { rating: productRatingView(row) };
};

/** The member's newest rating of each product, newest first. */
const myProductRatings: Handler<"feedback.myProductRatings"> = async ({ member, ctx }) => {
  const rows = await ctx.db
    .selectFrom("product_ratings")
    .selectAll()
    .distinctOn("item_id")
    .where("member_id", "=", member.id)
    .orderBy("item_id")
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .execute();
  rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || (a.id < b.id ? 1 : -1));
  return { items: rows.map(productRatingView) };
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
  routes.handle("feedback.rateProduct", { body: rateProductBody }, rateProduct); // POST /me/product-ratings
  routes.handle("feedback.myProductRatings", {}, myProductRatings); // GET /me/product-ratings
  routes.handle("feedback.storeAlerts", { query: alertsQuery }, storeAlerts); // GET /feedback/alerts
  routes.handle("feedback.attendStoreAlert", { params: idParam }, attendStoreAlert); // POST /feedback/alerts/:id/attend
};

export default feedbackModule;
