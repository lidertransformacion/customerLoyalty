import { sql } from "kysely";

import type { AdminMemberProfile, AdminMemberSearchRequest } from "@/src/contract/api";

import { toAiProfileView } from "../../ai/views";
import type { Queryable } from "../../db/tx";
import type { MemberRow } from "../../db/types";
import { postLedgerOnce } from "../../domain/ledger";
import { findMemberByCedula } from "../../domain/members";
import { toPurchaseViews } from "../../domain/purchases";
import { releaseAllHolds, settleRedemptions } from "../../domain/redemptions";
import { staffRefs } from "../../domain/staff";
import { liveStamps } from "../../domain/stamps";
import { heldTier } from "../../domain/tiers";
import { storeNames, toConsentRecord, toContactView, toRedemptionView, toStampView } from "../../domain/views";
import { audit } from "../../lib/audit";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { revokeAllSessions } from "../../lib/session";
import { z, zCedulaInput } from "../../lib/validate";
import {
  adminMemberRow,
  adminMemberRows,
  assertNotOwnMember,
  auditOrigin,
  idParams,
  requireReason,
  requireSomeField,
  toAdminLedgerEntryView,
  toAdminMemberRow,
  withAdminMemberLock,
  zReasonInput,
  type AdminRoutes,
} from "./shared";

/**
 * Members in the panel: search, the whole profile, the manual adjustment, suspending, restoring
 * and deleting, and the two marks (test account, control group).
 *
 * A cedula is looked up by its keyed hash and nothing else: exact match, in a POST body, never
 * partial. What comes back shows the last four digits. Neither the number nor the name that was
 * searched reaches the audit log; the row says how the search was made and how many it found.
 */

/** A search never returns more than this; the panel asks for a longer name instead of a second page. */
export const SEARCH_LIMIT = 50;
/** How many rows of each book the profile carries. */
export const PROFILE_LIMIT = 200;
/** No single adjustment is larger than this. A sanity bound, not a program rule. */
export const ADJUSTMENT_MAX = 100_000;

const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();

const searchBody: z.ZodType<AdminMemberSearchRequest> = z
  .strictObject({
    // letters only: a number typed in the name box is somebody's document, and is refused, not searched
    name: z.string().max(200).transform(collapse).pipe(z.string().min(3).max(80).regex(/^\D+$/)).optional(),
    cedula: zCedulaInput.optional(),
  })
  .refine((value) => (value.name === undefined) !== (value.cedula === undefined))
  .transform((value): AdminMemberSearchRequest => (value.cedula !== undefined ? { cedula: value.cedula } : { name: value.name ?? "" }));

const adjustBody = z.strictObject({
  delta: z
    .number()
    .int()
    .min(-ADJUSTMENT_MAX)
    .max(ADJUSTMENT_MAX)
    .refine((value) => value !== 0),
  reason: zReasonInput,
});

const statusBody = z.strictObject({
  status: z.enum(["active", "suspended", "deleted"]),
  reason: zReasonInput,
});

const flagsBody = z.strictObject({
  isTest: z.boolean().optional(),
  controlGroup: z.boolean().optional(),
});

const ACCENTED = "áéíóúüñÁÉÍÓÚÜÑ";
const PLAIN = "aeiouunaeiouun";

/** Lower case and without accents, the same way on both sides of the comparison. */
function fold(text: string): string {
  let folded = "";
  for (const char of text) {
    const index = ACCENTED.indexOf(char);
    folded += index >= 0 ? (PLAIN[index] ?? char) : char;
  }
  return folded.toLowerCase();
}

/** Every word typed must appear in the name, in any order: `gomez lau` finds `Laura Gómez`. */
function searchByName(db: Queryable, name: string): Promise<MemberRow[]> {
  const folded = sql<string>`translate(lower(members.name), ${ACCENTED}, ${PLAIN})`;
  let query = db.selectFrom("members").selectAll().where("status", "<>", "deleted").where("name", "is not", null);
  for (const word of fold(name).split(" ").filter(Boolean)) {
    const pattern = `%${word.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    query = query.where(sql<boolean>`${folded} like ${pattern}`);
  }
  return query.orderBy(sql`lower(members.name)`).orderBy("created_at").orderBy("id").limit(SEARCH_LIMIT).execute();
}

export function registerMemberRoutes(routes: AdminRoutes): void {
  routes.handle("admin.searchMembers", { body: searchBody }, async ({ staff, body, ctx, now, request }) => {
    const byCedula = "cedula" in body;
    const members = byCedula
      ? [(await findMemberByCedula(ctx.db, ctx.env.cedulaHmacKey, body.cedula)).member].filter((member): member is MemberRow => member !== null)
      : await searchByName(ctx.db, body.name);
    const items = await adminMemberRows(ctx.db, members, now);
    const only = byCedula ? members[0] : undefined;
    await audit(ctx.db, {
      ...auditOrigin(staff, request),
      action: "admin.member_searched",
      ...(only ? { target: { type: "member" as const, id: only.id } } : {}),
      details: { by: byCedula ? "document" : "name", results: items.length },
    });
    return { items };
  });

  routes.handle("admin.getMember", { params: idParams }, async ({ staff, params, ctx, now, request }) => {
    const found = await ctx.db.selectFrom("members").select(["id", "status"]).where("id", "=", params.id).executeTakeFirst();
    if (!found) throw apiError("not_found");
    // a hold whose ten minutes ran out gives its cerezas back before the balance is shown
    if (found.status !== "deleted") await settleRedemptions(ctx.db, found.id, now);

    const member = await ctx.db.selectFrom("members").selectAll().where("id", "=", params.id).executeTakeFirstOrThrow();
    const [stamps, contacts, sessions, ledger, consents, purchases, redemptions] = await Promise.all([
      liveStamps(ctx.db, member.id),
      ctx.db.selectFrom("member_contacts").selectAll().where("member_id", "=", member.id).where("removed_at", "is", null).orderBy("kind", "desc").orderBy("created_at").execute(),
      ctx.db
        .selectFrom("sessions")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("member_id", "=", member.id)
        .where("revoked_at", "is", null)
        .where("idle_expires_at", ">", now)
        .where("absolute_expires_at", ">", now)
        .executeTakeFirstOrThrow(),
      ctx.db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", member.id).orderBy("id", "desc").limit(PROFILE_LIMIT).execute(),
      ctx.db.selectFrom("consents").selectAll().where("member_id", "=", member.id).orderBy("id", "desc").execute(),
      ctx.db.selectFrom("purchases").selectAll().where("member_id", "=", member.id).orderBy("created_at", "desc").orderBy("id", "desc").limit(PROFILE_LIMIT).execute(),
      ctx.db.selectFrom("redemptions").selectAll().where("member_id", "=", member.id).orderBy("created_at", "desc").orderBy("id", "desc").limit(PROFILE_LIMIT).execute(),
    ]);
    const staffById = await staffRefs(ctx.db, [member.id_seen_by, ...ledger.map((row) => (row.actor_type === "staff" ? row.actor_id : null))]);
    const purchaseViews = await toPurchaseViews(ctx.db, purchases, { id: staff.id, role: staff.role, storeId: null }, now);
    const names = await storeNames(ctx.db);

    const profile: AdminMemberProfile = {
      member: {
        ...toAdminMemberRow(member, stamps, now, (await heldTier(ctx.db, member)).tier),
        contacts: contacts.map(toContactView),
        idSeenAt: member.id_seen_at ? member.id_seen_at.toISOString() : null,
        idSeenBy: member.id_seen_by ? (staffById.get(member.id_seen_by) ?? { id: member.id_seen_by, name: "" }) : null,
        redemptionsFrozenUntil: member.redemptions_frozen_until && member.redemptions_frozen_until > now ? member.redemptions_frozen_until.toISOString() : null,
        activeSessions: Number(sessions.n),
      },
      ledger: ledger.map((row) => toAdminLedgerEntryView(row, staffById, names)),
      stamps: stamps.map(toStampView),
      consents: consents.map(toConsentRecord),
      purchases: purchaseViews,
      redemptions: redemptions.map(toRedemptionView),
      // schema 6: the AI profile, when one is kept (only while `personalisation` stands)
      aiProfile: await ctx.db
        .selectFrom("member_ai_profiles")
        .selectAll()
        .where("member_id", "=", member.id)
        .executeTakeFirst()
        .then((row) => (row ? toAiProfileView(row, now) : null)),
    };
    await audit(ctx.db, { ...auditOrigin(staff, request), action: "admin.member_viewed", target: { type: "member", id: member.id } });
    return profile;
  });

  routes.handle("admin.adjustMember", { params: idParams, body: adjustBody }, async ({ staff, params, body, ctx, now, request, idempotencyKey }) => {
    const reason = requireReason(body.reason);
    const adjusting = withAdminMemberLock(ctx.db, params.id, async (trx, member) => {
      assertNotOwnMember(staff, member);
      // the Idempotency-Key is the source of the movement: the same request again finds the first row and moves nothing
      const posted = await postLedgerOnce(trx, member.id, {
        kind: "adjustment",
        delta: body.delta,
        sourceType: "adjustment",
        sourceId: idempotencyKey,
        actor: { type: "staff", id: staff.id },
        note: reason,
        at: now,
      });
      if (!posted.replayed) {
        await audit(trx, {
          ...auditOrigin(staff, request),
          action: "member.adjusted",
          target: { type: "member", id: member.id },
          details: { delta: posted.row.delta, balanceAfter: posted.row.balance_after, ledgerId: posted.row.id, reason },
        });
      }
      return posted.row;
    });
    // One key sent for two different members at the same instant: each holds its own member's lock,
    // so neither sees the other's row and the unique source key refuses the second insert.
    const row = await adjusting.catch((error: unknown) => {
      if (isUniqueViolation(error)) throw apiError("idempotency_key_reused", { cause: error });
      throw error;
    });
    const [member, staffById, names] = await Promise.all([adminMemberRow(ctx.db, params.id, now), staffRefs(ctx.db, [row.actor_id]), storeNames(ctx.db)]);
    return { entry: toAdminLedgerEntryView(row, staffById, names), member };
  });

  routes.handle("admin.setMemberStatus", { params: idParams, body: statusBody }, async ({ staff, params, body, ctx, now, request }) => {
    const reason = requireReason(body.reason);
    const origin = auditOrigin(staff, request);
    await withAdminMemberLock(ctx.db, params.id, async (trx, member) => {
      assertNotOwnMember(staff, member);
      const from = member.status;
      // the same status again (a second tap) changes nothing and leaves no line
      if (from === body.status) return;
      const target = { type: "member" as const, id: member.id };

      if (body.status === "deleted") {
        // Final. A reward still waiting goes back to the balance first, so no hold outlives the account.
        const released = await releaseAllHolds(trx, member.id, { type: "staff", id: staff.id }, now);
        for (const hold of released) {
          await audit(trx, {
            ...origin,
            action: "redemption.released",
            target: { type: "redemption", id: hold.id },
            details: { memberId: member.id, rewardId: hold.reward_id, cost: hold.cost, cause: "member_deleted" },
          });
        }
        await trx.updateTable("password_resets").set({ cancelled_at: now }).where("member_id", "=", member.id).where("used_at", "is", null).where("cancelled_at", "is", null).execute();
        // erased, not hidden: a contact marked `removed_at` would still hold the number
        const contacts = await trx.deleteFrom("member_contacts").where("member_id", "=", member.id).executeTakeFirst();
        // What the member's own withdrawal of `personalisation` erases (`PUT /me/consents/personalisation`),
        // a deletion erases too: the taste answers and the usage events kept under that permission.
        const tasteAnswers = await trx.deleteFrom("taste_answers").where("member_id", "=", member.id).executeTakeFirst();
        const usageEvents = await trx.deleteFrom("member_events").where("member_id", "=", member.id).executeTakeFirst();
        // schema 6: the AI profile made from them
        await trx.deleteFrom("member_ai_profiles").where("member_id", "=", member.id).execute();
        // schema 11: the last four of a document read by the identity provider (the decisions stay)
        await trx.updateTable("identity_sessions").set({ document_last4: null }).where("member_id", "=", member.id).where("document_last4", "is not", null).execute();
        const sessionsRevoked = await revokeAllSessions(trx, { memberId: member.id }, "member_deleted", now);
        // `status = 'deleted'` takes the row out of the unique index on the cedula: the number is free again.
        // A deleted account keeps no personal detail (0002): the optional gender and birth year go in the
        // same UPDATE, which the check `members_deleted_no_details` requires.
        await trx
          .updateTable("members")
          .set({ status: "deleted", deleted_at: now, name: null, gender: null, birth_year: null, demographics_asked_at: null })
          .where("id", "=", member.id)
          .execute();
        await audit(trx, {
          ...origin,
          action: "member.deleted",
          target,
          details: {
            from,
            reason,
            sessionsRevoked,
            contactsRemoved: Number(contacts.numDeletedRows),
            tasteAnswersRemoved: Number(tasteAnswers.numDeletedRows),
            eventsRemoved: Number(usageEvents.numDeletedRows),
            holdsReleased: released.length,
          },
        });
        return;
      }

      const sessionsRevoked = body.status === "suspended" ? await revokeAllSessions(trx, { memberId: member.id }, "member_suspended", now) : 0;
      await trx.updateTable("members").set({ status: body.status }).where("id", "=", member.id).execute();
      await audit(trx, { ...origin, action: "member.status_changed", target, details: { from, to: body.status, reason, sessionsRevoked } });
    });
    return { member: await adminMemberRow(ctx.db, params.id, now) };
  });

  routes.handle("admin.updateMember", { params: idParams, body: flagsBody }, async ({ staff, params, body, ctx, now, request }) => {
    requireSomeField(body);
    await withAdminMemberLock(ctx.db, params.id, async (trx, member) => {
      const changes: Record<string, { from: boolean; to: boolean }> = {};
      if (body.isTest !== undefined && body.isTest !== member.is_test) changes.isTest = { from: member.is_test, to: body.isTest };
      if (body.controlGroup !== undefined && body.controlGroup !== member.control_group) changes.controlGroup = { from: member.control_group, to: body.controlGroup };
      if (Object.keys(changes).length === 0) return;
      await trx
        .updateTable("members")
        .set({
          ...(changes.isTest ? { is_test: changes.isTest.to } : {}),
          ...(changes.controlGroup ? { control_group: changes.controlGroup.to } : {}),
        })
        .where("id", "=", member.id)
        .execute();
      await audit(trx, { ...auditOrigin(staff, request), action: "member.flags_changed", target: { type: "member", id: member.id }, details: changes });
    });
    return { member: await adminMemberRow(ctx.db, params.id, now) };
  });
}
