import { withTransaction } from "../../db/tx";
import { toPolicyView } from "../../domain/views";
import { audit } from "../../lib/audit";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { z, zIsoDateTime } from "../../lib/validate";
import { auditOrigin, type AdminRoutes } from "./shared";

/**
 * Policy versions: what a sign-up accepts and every consent row points at.
 *
 * A version is published and then never touched: there is no route to edit or remove one, and the
 * database refuses it too. A correction is a new version. The one in force is the newest whose
 * date has arrived (`currentPolicy` in `modules/core`).
 */

/** How far before "now" a publication may be dated: the clock of whoever filled the form, not history. */
const PAST_TOLERANCE_MS = 5 * 60 * 1000;

const zHttpsUrl = z
  .string()
  .max(500)
  .refine((value) => {
    if (!value.startsWith("https://") || /\s/.test(value)) return false;
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  });

const publishBody = z.strictObject({
  version: z.string().regex(/^[0-9A-Za-z._-]{1,32}$/),
  dataPolicyUrl: zHttpsUrl,
  termsUrl: zHttpsUrl,
  effectiveFrom: zIsoDateTime.optional(),
});

export function registerPolicyRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listPolicies", {}, async ({ ctx }) => {
    const rows = await ctx.db.selectFrom("policies").selectAll().orderBy("effective_from", "desc").orderBy("version", "desc").execute();
    return { items: rows.map(toPolicyView) };
  });

  routes.handle("admin.publishPolicy", { body: publishBody }, async ({ staff, body, ctx, now, request }) => {
    const effectiveFrom = body.effectiveFrom === undefined ? now : new Date(body.effectiveFrom);
    // a policy cannot have been in force before it was published
    if (effectiveFrom.getTime() < now.getTime() - PAST_TOLERANCE_MS) throw apiError("validation_failed", { fields: { effectiveFrom: "out_of_range" } });
    try {
      const row = await withTransaction(ctx.db, async (trx) => {
        const created = await trx
          .insertInto("policies")
          .values({ version: body.version, data_policy_url: body.dataPolicyUrl, terms_url: body.termsUrl, effective_from: effectiveFrom, created_at: now })
          .returningAll()
          .executeTakeFirstOrThrow();
        await audit(trx, {
          ...auditOrigin(staff, request),
          action: "policy.published",
          target: { type: "policy", id: created.version },
          details: { version: created.version, effectiveFrom: created.effective_from.toISOString() },
        });
        return created;
      });
      return { policy: toPolicyView(row) };
    } catch (error) {
      // versions are never rewritten: the same name again is refused, not replaced
      if (isUniqueViolation(error, "policies_pkey")) throw apiError("conflict", { message: "That policy version was already published." });
      throw error;
    }
  });
}
