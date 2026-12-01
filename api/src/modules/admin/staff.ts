import { ENFORCED_STAFF_ROLES, type AdminStaffRow, type StaffRole } from "@/src/contract/api";
import { SETUP_CODE_ATTEMPTS } from "@/src/data/rules";

import { withTransaction, type Queryable, type Trx } from "../../db/tx";
import type { StaffRow } from "../../db/types";
import { issueSetupCode } from "../../domain/staff";
import { audit } from "../../lib/audit";
import { cedulaParts } from "../../lib/cedula";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { revokeAllSessions } from "../../lib/session";
import { z, zCedulaInput, zName, zStoreId } from "../../lib/validate";
import { auditOrigin, idParams, requireSomeField, type AdminRoutes } from "./shared";

/**
 * The team: cashiers, leads and admins.
 *
 * An account is created without a password. The answer carries a one-time setup code, shown once,
 * with which the person sets their own at `/barra`; only its keyed hash is stored.
 *
 * The house always keeps one admin who can sign in. Deactivating or demoting the last one, or
 * erasing their password with a new setup code, is `409 conflict`: nobody else could create staff
 * again, and the bootstrap only runs while there is no active admin at all.
 */

const zUsername = z
  .string()
  .max(64)
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9][a-z0-9._-]{2,31}$/));

const zStoreIds = z.array(zStoreId).max(50);

const createBody = z.strictObject({
  username: zUsername,
  name: zName,
  role: z.enum(ENFORCED_STAFF_ROLES),
  storeIds: zStoreIds,
  cedula: zCedulaInput.optional(),
});

const updateBody = z.strictObject({
  name: zName.optional(),
  role: z.enum(ENFORCED_STAFF_ROLES).optional(),
  storeIds: zStoreIds.optional(),
  active: z.boolean().optional(),
  cedula: zCedulaInput.nullable().optional(),
});

/** The roles that work at the counter, where the own-account blocks need the person's own cedula (30-Nov review, S4). */
function needsCedula(role: StaffRole): boolean {
  return role === "cashier" || role === "store_lead";
}

/** Has a password, or a setup code that can still be used. */
function hasPassword(row: StaffRow, now: Date): boolean {
  if (row.password_hash !== null) return true;
  return row.setup_code_hash !== null && row.setup_code_expires_at !== null && row.setup_code_expires_at > now && row.setup_code_attempts < SETUP_CODE_ATTEMPTS;
}

function toStaffRow(row: StaffRow, storeIds: readonly string[], now: Date): AdminStaffRow {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: row.role,
    storeIds: [...storeIds].sort(),
    active: row.active,
    mustChangePassword: row.must_change_password,
    hasPassword: hasPassword(row, now),
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    hasCedula: row.cedula_hmac !== null,
  };
}

async function storesOf(db: Queryable, staffIds: readonly string[]): Promise<Map<string, string[]>> {
  const byStaff = new Map<string, string[]>();
  if (staffIds.length === 0) return byStaff;
  const rows = await db.selectFrom("staff_stores").select(["staff_id", "store_id"]).where("staff_id", "in", [...staffIds]).execute();
  for (const row of rows) {
    const list = byStaff.get(row.staff_id);
    if (list) list.push(row.store_id);
    else byStaff.set(row.staff_id, [row.store_id]);
  }
  return byStaff;
}

async function staffRowOf(db: Queryable, staffId: string, now: Date): Promise<AdminStaffRow> {
  const row = await db.selectFrom("staff_users").selectAll().where("id", "=", staffId).executeTakeFirst();
  if (!row) throw apiError("not_found");
  return toStaffRow(row, (await storesOf(db, [row.id])).get(row.id) ?? [], now);
}

/**
 * Where a role works: an admin nowhere in particular (any active store), a cashier or a lead at
 * one store at least. Returns the list without repeats.
 */
function storesForRole(role: StaffRole, storeIds: readonly string[]): string[] {
  const unique = [...new Set(storeIds)];
  if (role === "admin") {
    if (unique.length > 0) throw apiError("validation_failed", { fields: { storeIds: "invalid" } });
    return [];
  }
  if (unique.length === 0) throw apiError("validation_failed", { fields: { storeIds: "required" } });
  return unique;
}

async function assertStoresExist(trx: Trx, storeIds: readonly string[]): Promise<void> {
  if (storeIds.length === 0) return;
  const found = await trx.selectFrom("stores").select("id").where("id", "in", [...storeIds]).execute();
  if (found.length !== storeIds.length) throw apiError("validation_failed", { fields: { storeIds: "unknown" } });
}

async function replaceStores(trx: Trx, staffId: string, storeIds: readonly string[]): Promise<void> {
  await trx.deleteFrom("staff_stores").where("staff_id", "=", staffId).execute();
  if (storeIds.length > 0) {
    await trx.insertInto("staff_stores").values(storeIds.map((storeId) => ({ staff_id: staffId, store_id: storeId }))).execute();
  }
}

/**
 * Locks every active admin row, always in id order and always before the row being changed, so
 * two requests that each remove an admin take turns instead of deadlocking, and the second one
 * sees what the first left. Returns the admins as they are now.
 * (NO KEY: it does not hold up a purchase or a session that merely references one of them.)
 */
async function lockActiveAdmins(trx: Trx): Promise<{ id: string; password_hash: string | null }[]> {
  return trx.selectFrom("staff_users").select(["id", "password_hash"]).where("role", "=", "admin").where("active", "=", true).orderBy("id").forNoKeyUpdate().execute();
}

/** `409 conflict` unless another active admin, with a password of their own, stays behind. */
function assertAnotherAdminRemains(admins: readonly { id: string; password_hash: string | null }[], leavingId: string): void {
  const remaining = admins.filter((admin) => admin.id !== leavingId && admin.password_hash !== null);
  if (remaining.length === 0) throw apiError("conflict", { message: "The last active admin cannot be deactivated, demoted or left without a password." });
}

export function registerStaffRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listStaff", {}, async ({ ctx, now }) => {
    const rows = await ctx.db.selectFrom("staff_users").selectAll().orderBy("active", "desc").orderBy("name").orderBy("id").execute();
    const stores = await storesOf(
      ctx.db,
      rows.map((row) => row.id),
    );
    return { items: rows.map((row) => toStaffRow(row, stores.get(row.id) ?? [], now)) };
  });

  routes.handle("admin.createStaff", { body: createBody }, async ({ staff, body, ctx, now, request }) => {
    const storeIds = storesForRole(body.role, body.storeIds);
    if (needsCedula(body.role) && body.cedula === undefined) throw apiError("validation_failed", { fields: { cedula: "required" } });
    // their own cedula, kept only as the keyed hash members use: the counter refuses to credit it
    const ownCedula = body.cedula !== undefined ? cedulaParts(ctx.env.cedulaHmacKey, body.cedula).hmac : null;
    const origin = auditOrigin(staff, request);
    try {
      return await withTransaction(ctx.db, async (trx) => {
        await assertStoresExist(trx, storeIds);
        const created = await trx
          .insertInto("staff_users")
          .values({ username: body.username, name: body.name, role: body.role, cedula_hmac: ownCedula, must_change_password: true, created_by: staff.id, created_at: now })
          .returning("id")
          .executeTakeFirstOrThrow();
        await replaceStores(trx, created.id, storeIds);
        const setup = await issueSetupCode(trx, created.id, { passwordPepper: ctx.env.passwordPepper }, now);
        const target = { type: "staff" as const, id: created.id };
        await audit(trx, { ...origin, action: "staff.created", target, details: { role: body.role, storeIds, selfCheck: ownCedula !== null } });
        await audit(trx, { ...origin, action: "staff.setup_code_issued", target, details: { expiresAt: setup.expiresAt.toISOString(), first: true } });
        return { staff: await staffRowOf(trx, created.id, now), setupCode: setup.code, setupCodeExpiresAt: setup.expiresAt.toISOString() };
      });
    } catch (error) {
      if (isUniqueViolation(error, "staff_users_username_key")) throw apiError("username_taken");
      throw error;
    }
  });

  routes.handle("admin.updateStaff", { params: idParams, body: updateBody }, async ({ staff, params, body, ctx, now, request }) => {
    requireSomeField(body);
    const ownCedula = typeof body.cedula === "string" ? cedulaParts(ctx.env.cedulaHmacKey, body.cedula).hmac : null;
    await withTransaction(ctx.db, async (trx) => {
      const admins = await lockActiveAdmins(trx);
      const current = await trx.selectFrom("staff_users").selectAll().where("id", "=", params.id).forNoKeyUpdate().executeTakeFirst();
      if (!current) throw apiError("not_found");
      const currentStores = (await storesOf(trx, [current.id])).get(current.id) ?? [];

      const role = body.role ?? current.role;
      const active = body.active ?? current.active;
      // Becoming an admin drops the store list; leaving the role needs one, sent in the same request.
      // An edit that touches neither the role nor the stores leaves the list as it is.
      let storeIds = currentStores;
      if (body.storeIds !== undefined || role !== current.role) {
        storeIds = storesForRole(role, body.storeIds ?? (role === "admin" ? [] : currentStores));
        await assertStoresExist(trx, storeIds);
      }

      if (current.role === "admin" && current.active && (role !== "admin" || !active)) assertAnotherAdminRemains(admins, current.id);

      // Nobody clears or replaces their own cedula once it is on file: it is what stops them
      // crediting, redeeming or adjusting on their own account. Another admin can.
      if (current.id === staff.id && body.cedula !== undefined && current.cedula_hmac !== null) {
        const same = ownCedula !== null && ownCedula.equals(current.cedula_hmac);
        if (!same) throw apiError("forbidden", { message: "Your own cedula is changed by another admin.", details: { reason: "own_cedula" } });
      }
      // An active cashier or lead keeps one; an old account without it is given one on its next
      // edit, and can always be switched off.
      const cedulaAfter = body.cedula !== undefined ? ownCedula : current.cedula_hmac;
      if (needsCedula(role) && active && cedulaAfter === null) throw apiError("validation_failed", { fields: { cedula: "required" } });

      const changed: string[] = [];
      if (body.name !== undefined && body.name !== current.name) changed.push("name");
      if (role !== current.role) changed.push("role");
      if (active !== current.active) changed.push("active");
      if ([...storeIds].sort().join(",") !== [...currentStores].sort().join(",")) changed.push("storeIds");
      if (body.cedula !== undefined) changed.push("cedula");
      if (changed.length === 0) return;

      const deactivated = current.active && !active;
      await trx
        .updateTable("staff_users")
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          role,
          active,
          ...(body.cedula !== undefined ? { cedula_hmac: ownCedula } : {}),
          // a setup code that was never used must not outlive the account it was for
          ...(deactivated ? { deactivated_at: now, setup_code_hash: null, setup_code_expires_at: null, setup_code_attempts: 0 } : {}),
          ...(!current.active && active ? { deactivated_at: null } : {}),
        })
        .where("id", "=", current.id)
        .execute();
      if (changed.includes("storeIds")) await replaceStores(trx, current.id, storeIds);
      // switched off: every session of that person ends with this transaction
      const sessionsRevoked = deactivated ? await revokeAllSessions(trx, { staffId: current.id }, "staff_deactivated", now) : 0;

      await audit(trx, {
        ...auditOrigin(staff, request),
        action: "staff.updated",
        target: { type: "staff", id: current.id },
        details: { changed, role, active, storeIds, sessionsRevoked },
      });
    });
    return { staff: await staffRowOf(ctx.db, params.id, now) };
  });

  routes.handle("admin.issueStaffSetupCode", { params: idParams }, async ({ staff, params, ctx, now, request }) => {
    return withTransaction(ctx.db, async (trx) => {
      const admins = await lockActiveAdmins(trx);
      const current = await trx.selectFrom("staff_users").selectAll().where("id", "=", params.id).forNoKeyUpdate().executeTakeFirst();
      if (!current) throw apiError("not_found");
      if (!current.active) throw apiError("conflict", { message: "The account is deactivated; activate it first." });
      // the code erases the password: the only admin who can sign in keeps theirs
      if (current.role === "admin") assertAnotherAdminRemains(admins, current.id);

      const setup = await issueSetupCode(trx, current.id, { passwordPepper: ctx.env.passwordPepper }, now);
      const sessionsRevoked = await revokeAllSessions(trx, { staffId: current.id }, "setup_code_issued", now);
      await audit(trx, {
        ...auditOrigin(staff, request),
        action: "staff.setup_code_issued",
        target: { type: "staff", id: current.id },
        details: { expiresAt: setup.expiresAt.toISOString(), sessionsRevoked },
      });
      return { staff: await staffRowOf(trx, current.id, now), setupCode: setup.code, setupCodeExpiresAt: setup.expiresAt.toISOString() };
    });
  });
}
