import type { AdminStoreRow } from "@/src/contract/api";

import { withTransaction } from "../../db/tx";
import type { StoreRow } from "../../db/types";
import { toStoreView } from "../../domain/views";
import { audit } from "../../lib/audit";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { BUSINESS_TZ } from "../../lib/time";
import { z, zStoreId } from "../../lib/validate";
import { auditOrigin, requireSomeField, type AdminRoutes } from "./shared";

/**
 * The houses. A store is never deleted (purchases, stamps and staff point at it): it is switched
 * off with `active`, and `pilot` says whether the counter may register purchases there.
 */

/** The four houses use 10, 20, 30, 40: a new one lands this far after the last. */
const SORT_STEP = 10;

const zText = z
  .string()
  .max(200)
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1).max(80));

const zSortOrder = z.number().int().min(-100_000).max(100_000);
const zOdooId = z.number().int().min(1).max(2_147_483_647);

/** An IANA zone this runtime knows; anything else would break every business date of the store. */
const zTimeZone = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });

const storeParams = z.strictObject({ id: zStoreId });

const createBody = z.strictObject({
  id: zStoreId,
  name: zText,
  city: zText,
  pilot: z.boolean().optional(),
  sortOrder: zSortOrder.optional(),
  timezone: zTimeZone.optional(),
  odooPosConfigId: zOdooId.nullable().optional(),
});

const updateBody = z.strictObject({
  name: zText.optional(),
  city: zText.optional(),
  pilot: z.boolean().optional(),
  active: z.boolean().optional(),
  sortOrder: zSortOrder.optional(),
  odooPosConfigId: zOdooId.nullable().optional(),
});

function toAdminStoreRow(row: StoreRow): AdminStoreRow {
  return {
    ...toStoreView(row),
    active: row.active,
    sortOrder: row.sort_order,
    timezone: row.timezone,
    odooPosConfigId: row.odoo_pos_config_id,
    createdAt: row.created_at.toISOString(),
  };
}

/** A slug or an Odoo till that another store already has. */
function storeConflict(error: unknown): never {
  if (isUniqueViolation(error, "stores_pkey")) throw apiError("conflict", { message: "A store with that id already exists." });
  if (isUniqueViolation(error, "stores_odoo_pos_config_id_key")) throw apiError("conflict", { message: "Another store already has that Odoo till." });
  throw error;
}

export function registerStoreRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listStores", {}, async ({ ctx }) => {
    const rows = await ctx.db.selectFrom("stores").selectAll().orderBy("sort_order").orderBy("name").orderBy("id").execute();
    return { items: rows.map(toAdminStoreRow) };
  });

  routes.handle("admin.createStore", { body: createBody }, async ({ staff, body, ctx, now, request }) => {
    try {
      const row = await withTransaction(ctx.db, async (trx) => {
        let sortOrder = body.sortOrder;
        if (sortOrder === undefined) {
          const last = await trx.selectFrom("stores").select((eb) => eb.fn.max("sort_order").as("last")).executeTakeFirst();
          sortOrder = (last?.last ?? 0) + SORT_STEP;
        }
        const created = await trx
          .insertInto("stores")
          .values({
            id: body.id,
            name: body.name,
            city: body.city,
            pilot: body.pilot ?? false,
            sort_order: sortOrder,
            timezone: body.timezone ?? BUSINESS_TZ,
            odoo_pos_config_id: body.odooPosConfigId ?? null,
            created_at: now,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        await audit(trx, {
          ...auditOrigin(staff, request),
          action: "store.created",
          target: { type: "store", id: created.id },
          storeId: created.id,
          details: { pilot: created.pilot, sortOrder: created.sort_order, timezone: created.timezone },
        });
        return created;
      });
      return { store: toAdminStoreRow(row) };
    } catch (error) {
      return storeConflict(error);
    }
  });

  routes.handle("admin.updateStore", { params: storeParams, body: updateBody }, async ({ staff, params, body, ctx, request }) => {
    requireSomeField(body);
    try {
      const row = await withTransaction(ctx.db, async (trx) => {
        const current = await trx.selectFrom("stores").selectAll().where("id", "=", params.id).forNoKeyUpdate().executeTakeFirst();
        if (!current) throw apiError("not_found");

        const changed: string[] = [];
        if (body.name !== undefined && body.name !== current.name) changed.push("name");
        if (body.city !== undefined && body.city !== current.city) changed.push("city");
        if (body.pilot !== undefined && body.pilot !== current.pilot) changed.push("pilot");
        if (body.active !== undefined && body.active !== current.active) changed.push("active");
        if (body.sortOrder !== undefined && body.sortOrder !== current.sort_order) changed.push("sortOrder");
        if (body.odooPosConfigId !== undefined && body.odooPosConfigId !== current.odoo_pos_config_id) changed.push("odooPosConfigId");
        if (changed.length === 0) return current;

        const updated = await trx
          .updateTable("stores")
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.city !== undefined ? { city: body.city } : {}),
            ...(body.pilot !== undefined ? { pilot: body.pilot } : {}),
            ...(body.active !== undefined ? { active: body.active } : {}),
            ...(body.sortOrder !== undefined ? { sort_order: body.sortOrder } : {}),
            ...(body.odooPosConfigId !== undefined ? { odoo_pos_config_id: body.odooPosConfigId } : {}),
          })
          .where("id", "=", current.id)
          .returningAll()
          .executeTakeFirstOrThrow();
        await audit(trx, {
          ...auditOrigin(staff, request),
          action: "store.updated",
          target: { type: "store", id: current.id },
          storeId: current.id,
          details: { changed, pilot: updated.pilot, active: updated.active, sortOrder: updated.sort_order },
        });
        return updated;
      });
      return { store: toAdminStoreRow(row) };
    } catch (error) {
      return storeConflict(error);
    }
  });
}
