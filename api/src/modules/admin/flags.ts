import type { FlagRow } from "@/src/contract/api";
import { FLAG_DEFAULTS, FLAG_KEYS, type FlagKey } from "@/src/contract/flags";

import { withTransaction } from "../../db/tx";
import { staffRefs } from "../../domain/staff";
import { audit } from "../../lib/audit";
import { z } from "../../lib/validate";
import { auditOrigin, type AdminRoutes } from "./shared";

/**
 * The switches: every feature of the pilot and the kill switch (`maintenance`).
 *
 * The switch and its audit line are one transaction (`ctx.flags.write`), and the cache is dropped
 * with `ctx.flags.invalidate()` only once that has committed, so the very next request sees the
 * new value and a load that was already on its way cannot put the old one back.
 *
 * `PUT /admin/flags/:key` is the one admin write that still answers during maintenance, or
 * nobody could switch it off.
 */

const flagParams = z.strictObject({ key: z.enum(FLAG_KEYS) });
const flagBody = z.strictObject({ enabled: z.boolean() });

/** What a switch that was never written reads as: its Monday default, changed by nobody, at no time. */
const NEVER = new Date(0).toISOString();

type StoredFlag = { key: string; enabled: boolean; updated_by: string | null; updated_at: Date };

export function registerFlagRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listFlags", {}, async ({ ctx }) => {
    const rows = await ctx.db.selectFrom("feature_flags").selectAll().execute();
    const stored = new Map<string, StoredFlag>(rows.map((row) => [row.key, row]));
    const staffById = await staffRefs(ctx.db, rows.map((row) => row.updated_by));
    // in the order of the contract, and only the switches this build knows
    const items = FLAG_KEYS.map((key): FlagRow => {
      const row = stored.get(key);
      if (!row) return { key, enabled: FLAG_DEFAULTS[key], updatedAt: NEVER, updatedBy: null };
      return { key, enabled: row.enabled, updatedAt: row.updated_at.toISOString(), updatedBy: row.updated_by ? (staffById.get(row.updated_by) ?? { id: row.updated_by, name: "" }) : null };
    });
    return { items };
  });

  routes.handle("admin.setFlag", { params: flagParams, body: flagBody }, async ({ staff, params, body, ctx, now, request }) => {
    const key: FlagKey = params.key;
    const result = await withTransaction(ctx.db, async (trx) => {
      const current = await trx.selectFrom("feature_flags").selectAll().where("key", "=", key).forUpdate().executeTakeFirst();
      const previous = current ? current.enabled : FLAG_DEFAULTS[key];
      // already there: nothing changes hands and nothing is logged
      if (current && current.enabled === body.enabled) return { row: current, changed: false };
      const row = await ctx.flags.write(trx, key, body.enabled, staff.id, now);
      await audit(trx, {
        ...auditOrigin(staff, request),
        action: "flag.updated",
        target: { type: "flag", id: key },
        details: { enabled: body.enabled, previous },
      });
      return { row, changed: true };
    });
    // after the commit, never before: a request in between must not cache the old value again for ten seconds
    if (result.changed) ctx.flags.invalidate();
    const updatedBy = result.row.updated_by ? ((await staffRefs(ctx.db, [result.row.updated_by])).get(result.row.updated_by) ?? { id: result.row.updated_by, name: "" }) : null;
    return { flag: { key, enabled: result.row.enabled, updatedAt: result.row.updated_at.toISOString(), updatedBy } };
  });
}
