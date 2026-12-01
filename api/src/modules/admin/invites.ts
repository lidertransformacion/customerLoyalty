import type { InviteCodeView } from "@/src/contract/api";

import { withTransaction } from "../../db/tx";
import type { InviteCodeRow } from "../../db/types";
import { audit } from "../../lib/audit";
import { normaliseInviteCode, randomInviteCode } from "../../lib/codes";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { z, zIsoDateTime, zStoreId } from "../../lib/validate";
import { auditOrigin, idParams, requireSomeField, type AdminRoutes } from "./shared";

/**
 * Invite codes: one per cohort of the closed pilot. The code itself is what lets somebody sign
 * up, so it is shown in the panel and never written to the audit log; a line names the row by id.
 */

/** No cohort of the pilot is larger than this. A sanity bound, not a program rule. */
export const INVITE_MAX_USES = 100_000;
/** How many times a generated code is drawn again when it collides with an existing one. */
const GENERATE_ATTEMPTS = 5;

const zLabel = z
  .string()
  .max(200)
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1).max(80));

const zCode = z
  .string()
  .max(64)
  .transform(normaliseInviteCode)
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9-]{3,31}$/));

const zMaxUses = z.number().int().min(1).max(INVITE_MAX_USES);

const createBody = z.strictObject({
  code: zCode.optional(),
  label: zLabel,
  maxUses: zMaxUses,
  expiresAt: zIsoDateTime.nullable().optional(),
  storeId: zStoreId.nullable().optional(),
});

const updateBody = z.strictObject({
  label: zLabel.optional(),
  maxUses: zMaxUses.optional(),
  expiresAt: zIsoDateTime.nullable().optional(),
  active: z.boolean().optional(),
});

function toInviteCodeView(row: InviteCodeRow): InviteCodeView {
  return {
    id: row.id,
    code: row.code,
    label: row.label,
    maxUses: row.max_uses,
    uses: row.uses,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    active: row.active,
    storeId: row.store_id,
    createdAt: row.created_at.toISOString(),
  };
}

export function registerInviteRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listInviteCodes", {}, async ({ ctx }) => {
    const rows = await ctx.db.selectFrom("invite_codes").selectAll().orderBy("created_at", "desc").orderBy("id").execute();
    return { items: rows.map(toInviteCodeView) };
  });

  routes.handle("admin.createInviteCode", { body: createBody }, async ({ staff, body, ctx, now, request }) => {
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
    // a code that is born expired lets nobody in: almost certainly a wrong date
    if (expiresAt && expiresAt <= now) throw apiError("validation_failed", { fields: { expiresAt: "out_of_range" } });
    const storeId = body.storeId ?? null;
    if (storeId !== null) {
      const store = await ctx.db.selectFrom("stores").select("id").where("id", "=", storeId).executeTakeFirst();
      if (!store) throw apiError("validation_failed", { fields: { storeId: "unknown" } });
    }

    const attempts = body.code === undefined ? GENERATE_ATTEMPTS : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const code = body.code ?? randomInviteCode();
      try {
        const row = await withTransaction(ctx.db, async (trx) => {
          const created = await trx
            .insertInto("invite_codes")
            .values({ code, label: body.label, max_uses: body.maxUses, expires_at: expiresAt, store_id: storeId, created_by: staff.id, created_at: now })
            .returningAll()
            .executeTakeFirstOrThrow();
          await audit(trx, {
            ...auditOrigin(staff, request),
            action: "invite_code.created",
            target: { type: "invite_code", id: created.id },
            storeId,
            details: { maxUses: created.max_uses, expiresAt: created.expires_at ? created.expires_at.toISOString() : null, generated: body.code === undefined },
          });
          return created;
        });
        return { inviteCode: toInviteCodeView(row) };
      } catch (error) {
        if (!isUniqueViolation(error, "invite_codes_code_key")) throw error;
        if (body.code !== undefined) throw apiError("invite_code_taken");
        // a generated code that already exists: draw another
      }
    }
    throw apiError("conflict", { message: "Could not generate a free invite code; send one." });
  });

  routes.handle("admin.updateInviteCode", { params: idParams, body: updateBody }, async ({ staff, params, body, ctx, request }) => {
    requireSomeField(body);
    const row = await withTransaction(ctx.db, async (trx) => {
      // locked: a sign-up counting a use and this edit lowering the limit take turns
      const current = await trx.selectFrom("invite_codes").selectAll().where("id", "=", params.id).forNoKeyUpdate().executeTakeFirst();
      if (!current) throw apiError("not_found");
      if (body.maxUses !== undefined && body.maxUses < current.uses) throw apiError("validation_failed", { fields: { maxUses: "out_of_range" } });

      const expiresAt = body.expiresAt === undefined ? current.expires_at : body.expiresAt === null ? null : new Date(body.expiresAt);
      const changed: string[] = [];
      if (body.label !== undefined && body.label !== current.label) changed.push("label");
      if (body.maxUses !== undefined && body.maxUses !== current.max_uses) changed.push("maxUses");
      if (body.active !== undefined && body.active !== current.active) changed.push("active");
      if ((expiresAt?.getTime() ?? null) !== (current.expires_at?.getTime() ?? null)) changed.push("expiresAt");
      if (changed.length === 0) return current;

      const updated = await trx
        .updateTable("invite_codes")
        .set({
          ...(body.label !== undefined ? { label: body.label } : {}),
          ...(body.maxUses !== undefined ? { max_uses: body.maxUses } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
          expires_at: expiresAt,
        })
        .where("id", "=", current.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, {
        ...auditOrigin(staff, request),
        action: "invite_code.updated",
        target: { type: "invite_code", id: current.id },
        storeId: current.store_id,
        details: { changed, maxUses: updated.max_uses, active: updated.active, expiresAt: updated.expires_at ? updated.expires_at.toISOString() : null, uses: updated.uses },
      });
      return updated;
    });
    return { inviteCode: toInviteCodeView(row) };
  });
}
