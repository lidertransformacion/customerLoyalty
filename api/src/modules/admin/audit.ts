import { sql } from "kysely";

import { AUDIT_ACTIONS, STAFF_ROLES, type AdminAuditQuery, type AuditAction, type AuditRow, type StaffRole } from "@/src/contract/api";

import { staffRefs } from "../../domain/staff";
import { audit } from "../../lib/audit";
import { decodeCursor, pageOf } from "../../lib/cursor";
import { apiError } from "../../lib/errors";
import { DEFAULT_PAGE_SIZE, z, zIsoDateTime, zPageQuery, zStoreId, zUuid } from "../../lib/validate";
import { auditOrigin, type AdminRoutes } from "./shared";

/**
 * Reading the audit log: who did what, newest first, paged by the row id (it only grows).
 * Filtered by one member (`targetType=member&targetId=…`), it also lists the counter searches whose
 * results named that member, so the panel answers "who looked this member up".
 * Reading it is itself written down, after the page was read, so a page never lists its own line.
 */

const auditQuery: z.ZodType<AdminAuditQuery> = z.strictObject({
  ...zPageQuery.shape,
  actorId: zUuid.optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  targetType: z.string().regex(/^[a-z_]{1,40}$/).optional(),
  targetId: z.string().min(1).max(64).optional(),
  storeId: zStoreId.optional(),
  from: zIsoDateTime.optional(),
  to: zIsoDateTime.optional(),
});

function isStaffRole(value: string | null): value is StaffRole {
  return value !== null && (STAFF_ROLES as readonly string[]).includes(value);
}

export function registerAuditRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listAudit", { query: auditQuery }, async ({ staff, query, ctx, request }) => {
    const from = query.from === undefined ? null : new Date(query.from);
    const to = query.to === undefined ? null : new Date(query.to);
    if (from && to && from > to) throw apiError("validation_failed", { fields: { "query.from": "out_of_range" } });
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const after = decodeCursor(query.cursor, ["string"]);
    if (after && !/^\d{1,18}$/.test(after[0])) throw apiError("validation_failed", { fields: { "query.cursor": "invalid" } });

    let select = ctx.db.selectFrom("audit_log").selectAll();
    if (query.actorId !== undefined) select = select.where("actor_id", "=", query.actorId);
    if (query.action !== undefined) select = select.where("action", "=", query.action);
    const targetId = query.targetId;
    if (query.targetType === "member" && targetId !== undefined) {
      // a member's lines, and every counter search that returned them (`details.memberIds`): "who looked this member up"
      select = select.where((eb) =>
        eb.or([
          eb.and([eb("target_type", "=", "member"), eb("target_id", "=", targetId)]),
          eb.and([eb("action", "=", "counter.member_searched"), sql<boolean>`details -> 'memberIds' @> jsonb_build_array(${targetId}::text)`]),
        ]),
      );
    } else {
      if (query.targetType !== undefined) select = select.where("target_type", "=", query.targetType);
      if (targetId !== undefined) select = select.where("target_id", "=", targetId);
    }
    if (query.storeId !== undefined) select = select.where("store_id", "=", query.storeId);
    if (from) select = select.where("at", ">=", from);
    if (to) select = select.where("at", "<=", to);
    if (after) select = select.where("id", "<", after[0]);

    const fetched = await select.orderBy("id", "desc").limit(limit + 1).execute();
    const page = pageOf(fetched, limit, (row) => [row.id]);
    const staffById = await staffRefs(ctx.db, page.rows.map((row) => (row.actor_type === "staff" ? row.actor_id : null)));
    const items = page.rows.map(
      (row): AuditRow => ({
        id: row.id,
        at: row.at.toISOString(),
        actorType: row.actor_type,
        actorId: row.actor_id,
        // staff by name; a member is shown by id only
        actorName: row.actor_type === "staff" && row.actor_id ? (staffById.get(row.actor_id)?.name ?? null) : null,
        actorRole: isStaffRole(row.actor_role) ? row.actor_role : null,
        action: row.action as AuditAction,
        targetType: row.target_type,
        targetId: row.target_id,
        storeId: row.store_id,
        requestId: row.request_id,
        details: row.details,
      }),
    );

    const filters: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(query)) {
      // `targetId` may be anything somebody typed in the address bar: it is not copied into the log
      if (value !== undefined && key !== "cursor" && key !== "targetId") filters[key] = value;
    }
    await audit(ctx.db, { ...auditOrigin(staff, request), action: "admin.audit_viewed", details: { filters, results: items.length } });
    return { items, nextCursor: page.nextCursor };
  });
}
