import { REDEMPTION_VOID_REASONS, REVERSAL_REASONS, type AdminPurchasesQuery, type AdminRedemptionRow, type AdminRedemptionsQuery } from "@/src/contract/api";

import { withMemberLock, type Queryable } from "../../db/tx";
import type { RedemptionRow } from "../../db/types";
import { reversePurchase, toPurchaseViews } from "../../domain/purchases";
import { voidRedemption, voidWindow } from "../../domain/redemptions";
import { staffRefs } from "../../domain/staff";
import { toRedemptionView } from "../../domain/views";
import { audit, looksLikeCedula } from "../../lib/audit";
import { decodeCursor, pageOf } from "../../lib/cursor";
import { apiError, isApiError } from "../../lib/errors";
import { BUSINESS_TZ, endOfBusinessDate, startOfBusinessDate } from "../../lib/time";
import { DEFAULT_PAGE_SIZE, z, zIsoDate, zPageQuery, zStoreId, zUuid } from "../../lib/validate";
import { auditOrigin, idParams, type AdminRoutes } from "./shared";

/**
 * Purchases and redemptions as the panel lists them, the admin's reversal, and the admin's void of
 * a delivered redemption (0002).
 *
 * Both lists are keyset pages, newest first, on `(created_at, id)`. Both columns are written by
 * the API from its own clock (millisecond precision), so the cursor names a row exactly.
 */

const purchasesQuery: z.ZodType<AdminPurchasesQuery> = z.strictObject({
  ...zPageQuery.shape,
  storeId: zStoreId.optional(),
  from: zIsoDate.optional(),
  to: zIsoDate.optional(),
  status: z.enum(["posted", "reversed"]).optional(),
  staffId: zUuid.optional(),
  memberId: zUuid.optional(),
  identifiedBy: z.enum(["qr", "cedula"]).optional(),
});

const redemptionsQuery: z.ZodType<AdminRedemptionsQuery> = z.strictObject({
  ...zPageQuery.shape,
  status: z.enum(["held", "consumed", "released", "expired"]).optional(),
  storeId: zStoreId.optional(),
  from: zIsoDate.optional(),
  to: zIsoDate.optional(),
  memberId: zUuid.optional(),
  voided: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  initiatedBy: z.enum(["member", "counter"]).optional(),
});

const voidBody = z.strictObject({
  reason: z.enum(REDEMPTION_VOID_REASONS),
  note: z.string().max(280).optional(),
});

const reverseBody = z.strictObject({
  reason: z.enum(REVERSAL_REASONS),
  note: z.string().max(280).optional(),
});

function assertRange(from: string | undefined, to: string | undefined): void {
  if (from !== undefined && to !== undefined && from > to) throw apiError("validation_failed", { fields: { "query.from": "out_of_range" } });
}

/** `[createdAt, id]` of the last row of the previous page, checked before it reaches a query. */
function pageCursor(cursor: string | undefined): { at: Date; id: string } | null {
  const parts = decodeCursor(cursor, ["string", "string"]);
  if (!parts) return null;
  const at = new Date(parts[0]);
  if (Number.isNaN(at.getTime()) || !zUuid.safeParse(parts[1]).success) throw apiError("validation_failed", { fields: { "query.cursor": "invalid" } });
  return { at, id: parts[1] };
}

/** The filters that were set, for the audit line: ids, dates and codes only. */
function usedFilters(query: Record<string, unknown>): Record<string, unknown> {
  const filters: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && key !== "cursor") filters[key] = value;
  }
  return filters;
}

/** Redemptions as rows of the panel: the member's name, who handed it over, who voided it and why, its peso value. */
async function toAdminRedemptionRows(db: Queryable, rows: readonly RedemptionRow[]): Promise<AdminRedemptionRow[]> {
  const memberIds = [...new Set(rows.map((row) => row.member_id))];
  const [members, staffById] = await Promise.all([
    memberIds.length > 0 ? db.selectFrom("members").select(["id", "name"]).where("id", "in", memberIds).execute() : Promise.resolve([]),
    staffRefs(db, rows.flatMap((row) => [row.consumed_by, row.voided_by])),
  ]);
  const names = new Map(members.map((member) => [member.id, member.name ?? ""]));
  const ref = (id: string | null) => (id ? (staffById.get(id) ?? { id, name: "" }) : null);
  return rows.map(
    (row): AdminRedemptionRow => ({
      ...toRedemptionView(row),
      memberId: row.member_id,
      memberName: names.get(row.member_id) ?? "",
      consumedBy: ref(row.consumed_by),
      valueCop: row.value_cop,
      costCop: row.cost_cop,
      voidedBy: ref(row.voided_by),
      voidReason: row.void_reason,
      presenceInput: row.presence_input,
    }),
  );
}

export function registerPurchaseRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listPurchases", { query: purchasesQuery }, async ({ staff, query, ctx, now, request }) => {
    assertRange(query.from, query.to);
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const after = pageCursor(query.cursor);

    let select = ctx.db.selectFrom("purchases").selectAll();
    if (query.storeId !== undefined) select = select.where("store_id", "=", query.storeId);
    if (query.from !== undefined) select = select.where("business_date", ">=", query.from);
    if (query.to !== undefined) select = select.where("business_date", "<=", query.to);
    if (query.status !== undefined) select = select.where("status", "=", query.status);
    if (query.staffId !== undefined) select = select.where("staff_id", "=", query.staffId);
    if (query.memberId !== undefined) select = select.where("member_id", "=", query.memberId);
    if (query.identifiedBy !== undefined) select = select.where("identified_by", "=", query.identifiedBy);
    if (after) select = select.where((eb) => eb.or([eb("created_at", "<", after.at), eb.and([eb("created_at", "=", after.at), eb("id", "<", after.id)])]));

    const fetched = await select.orderBy("created_at", "desc").orderBy("id", "desc").limit(limit + 1).execute();
    const page = pageOf(fetched, limit, (row) => [row.created_at.toISOString(), row.id]);
    const items = await toPurchaseViews(ctx.db, page.rows, { id: staff.id, role: staff.role, storeId: null }, now);

    await audit(ctx.db, {
      ...auditOrigin(staff, request),
      action: "admin.purchases_listed",
      ...(query.memberId !== undefined ? { target: { type: "member" as const, id: query.memberId } } : {}),
      storeId: query.storeId ?? null,
      details: { filters: usedFilters(query), results: items.length },
    });
    return { items, nextCursor: page.nextCursor };
  });

  routes.handle("admin.reversePurchase", { params: idParams, body: reverseBody }, async ({ staff, params, body, ctx, now, request }) => {
    // the note is stored beside the purchase: a document number does not belong there either
    if (body.note !== undefined && looksLikeCedula(body.note)) throw apiError("validation_failed", { fields: { note: "invalid" } });
    const purchase = await ctx.db.selectFrom("purchases").selectAll().where("id", "=", params.id).executeTakeFirst();
    if (!purchase) throw apiError("not_found");
    const store = await ctx.db.selectFrom("stores").select("timezone").where("id", "=", purchase.store_id).executeTakeFirst();
    const origin = auditOrigin(staff, request);

    let reversed;
    try {
      reversed = await withMemberLock(ctx.db, purchase.member_id, async (trx, member) => {
        const result = await reversePurchase(trx, member, purchase, {
          by: { id: staff.id, role: staff.role, storeId: null },
          reason: body.reason,
          note: body.note ?? null,
          now,
          timeZone: store?.timezone ?? BUSINESS_TZ,
        });
        for (const hold of result.releasedRedemptions) {
          await audit(trx, {
            ...origin,
            action: "redemption.released",
            target: { type: "redemption", id: hold.id },
            details: { memberId: member.id, rewardId: hold.reward_id, cost: hold.cost, cause: "purchase_reversed", purchaseId: result.purchase.id },
          });
        }
        await audit(trx, {
          ...origin,
          action: "purchase.reversed",
          target: { type: "purchase", id: result.purchase.id },
          storeId: result.purchase.store_id,
          // the same keys the counter writes for its own reversals, so one filter reads both
          details: {
            memberId: member.id,
            purchaseStoreId: result.purchase.store_id,
            reasonCode: body.reason,
            hasNote: result.purchase.reversal_note !== null,
            cerezasReversed: result.reversed,
            shortfall: result.shortfall,
            revokedStamps: result.revokedStamps,
            movedStamps: result.movedStamps,
            debtAfter: result.debtAfter,
            releasedRedemptionIds: result.releasedRedemptions.map((hold) => hold.id),
            via: "panel",
          },
        });
        return result.purchase;
      });
    } catch (error) {
      // the purchase is there but its account was deleted: there is no balance left to correct
      if (isApiError(error) && error.code === "member_not_found") throw apiError("conflict", { message: "The account of this purchase was deleted." });
      throw error;
    }
    const [view] = await toPurchaseViews(ctx.db, [reversed], { id: staff.id, role: staff.role, storeId: null }, now);
    if (!view) throw apiError("internal");
    return { purchase: view };
  });

  routes.handle("admin.listRedemptions", { query: redemptionsQuery }, async ({ staff, query, ctx, now, request }) => {
    assertRange(query.from, query.to);
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const after = pageCursor(query.cursor);

    // `from` and `to` are business dates of the day the reward was held; `storeId` is where it was handed over
    let select = ctx.db.selectFrom("redemptions").selectAll();
    if (query.status !== undefined) select = select.where("status", "=", query.status);
    if (query.storeId !== undefined) select = select.where("consumed_store_id", "=", query.storeId);
    if (query.from !== undefined) select = select.where("created_at", ">=", startOfBusinessDate(query.from, BUSINESS_TZ));
    if (query.to !== undefined) select = select.where("created_at", "<", endOfBusinessDate(query.to, BUSINESS_TZ));
    if (query.memberId !== undefined) select = select.where("member_id", "=", query.memberId);
    if (query.voided !== undefined) select = select.where("voided_at", query.voided ? "is not" : "is", null);
    if (query.initiatedBy !== undefined) select = select.where("initiated_by", "=", query.initiatedBy);
    if (after) select = select.where((eb) => eb.or([eb("created_at", "<", after.at), eb.and([eb("created_at", "=", after.at), eb("id", "<", after.id)])]));

    const fetched = await select.orderBy("created_at", "desc").orderBy("id", "desc").limit(limit + 1).execute();
    const page = pageOf(fetched, limit, (row) => [row.created_at.toISOString(), row.id]);

    const items = await toAdminRedemptionRows(ctx.db, page.rows);

    await audit(ctx.db, {
      ...auditOrigin(staff, request),
      action: "admin.redemptions_listed",
      ...(query.memberId !== undefined ? { target: { type: "member" as const, id: query.memberId } } : {}),
      storeId: query.storeId ?? null,
      details: { filters: usedFilters(query), results: items.length },
    });
    return { items, nextCursor: page.nextCursor };
  });

  /**
   * Any delivered redemption, any store, any time: how a mistake found after the day is corrected
   * without leaving it counted as delivered. The cerezas go back; the member's allowance of the day
   * does not. Nobody voids on the account that has their own cedula.
   */
  routes.handle("admin.voidRedemption", { params: idParams, body: voidBody }, async ({ staff, params, body, ctx, now, request }) => {
    // the note is stored on the redemption: a document number does not belong there
    if (body.note !== undefined && looksLikeCedula(body.note)) throw apiError("validation_failed", { fields: { note: "invalid" } });
    const found = await ctx.db.selectFrom("redemptions").select(["id", "member_id"]).where("id", "=", params.id).executeTakeFirst();
    if (!found) throw apiError("not_found");
    const origin = auditOrigin(staff, request);

    let voided: RedemptionRow;
    try {
      voided = await withMemberLock(ctx.db, found.member_id, async (trx, member) => {
        // read again under the member's lock: a counter void may have won the race
        const redemption = await trx.selectFrom("redemptions").selectAll().where("id", "=", params.id).executeTakeFirstOrThrow();
        if (redemption.status !== "consumed") throw apiError("not_found");
        if (redemption.voided_at !== null) throw apiError("already_voided");
        if (staff.cedulaHmac && staff.cedulaHmac.length === member.cedula_hmac.length && staff.cedulaHmac.equals(member.cedula_hmac)) {
          throw apiError("self_redemption_blocked");
        }
        // nor a hand-over of their own: another admin voids it (30-Nov review, N3)
        if (redemption.consumed_by === staff.id) throw apiError("self_redemption_blocked");
        if (!voidWindow(redemption, { id: staff.id, role: staff.role, storeId: null }, BUSINESS_TZ, now).allowed) throw apiError("forbidden");
        const result = await voidRedemption(trx, member, redemption, { staffId: staff.id, reason: body.reason, note: body.note ?? null, now });
        await audit(trx, {
          ...origin,
          action: "redemption.voided",
          target: { type: "redemption", id: result.id },
          storeId: result.consumed_store_id,
          details: { memberId: member.id, rewardId: result.reward_id, cost: result.cost, reason: body.reason, hasNote: result.void_note !== null, via: "panel" },
        });
        return result;
      });
    } catch (error) {
      // the redemption is there but its account was deleted: there is no balance left to give back to
      if (isApiError(error) && error.code === "member_not_found") throw apiError("conflict", { message: "The account of this redemption was deleted." });
      throw error;
    }
    const [row] = await toAdminRedemptionRows(ctx.db, [voided]);
    if (!row) throw apiError("internal");
    return { redemption: row };
  });
}
