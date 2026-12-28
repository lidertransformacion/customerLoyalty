import { normaliseContact } from "@/src/data/rules";

import { withMemberLock } from "../../db/tx";
import type { ContactRow } from "../../db/types";
import { toContactView } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField, isUniqueViolation } from "../../lib/errors";
import { memberViewNow } from "./view";

/**
 * A phone or an email to help recover the account later. Stored unverified on Monday: nothing is
 * sent yet. One live contact per kind; the full value goes in and never comes back out (every
 * view masks it, and neither the audit log nor the request log sees it).
 */

/**
 * The one spelling of a contact, as the table's check wants it, or null when it cannot be one:
 * `normaliseContact` of `src/data/rules.ts`, the reading the member's form also uses. Phone:
 * E.164, a ten-digit Colombian mobile typed without its prefix gets `+57`. Email: trimmed, lower case.
 */
export { normaliseContact };

/** `POST /me/contacts`. Replaces the previous contact of that kind; the same value again changes nothing. */
export const addContact: Handler<"me.addContact"> = async ({ member, body, ctx, now, request }) => {
  const value = normaliseContact(body.kind, body.value);
  if (!value) throw invalidField("value");

  const contact = await withMemberLock(ctx.db, member.id, async (trx, locked): Promise<ContactRow> => {
    const previous = await trx
      .selectFrom("member_contacts")
      .selectAll()
      .where("member_id", "=", locked.id)
      .where("kind", "=", body.kind)
      .where("removed_at", "is", null)
      .executeTakeFirst();
    if (previous?.value === value) return previous;
    if (previous) await trx.updateTable("member_contacts").set({ removed_at: now }).where("id", "=", previous.id).execute();

    let added: ContactRow;
    try {
      added = await trx
        .insertInto("member_contacts")
        .values({ member_id: locked.id, kind: body.kind, value, created_at: now })
        .returningAll()
        .executeTakeFirstOrThrow();
    } catch (error) {
      // 0016: a phone is the door of one account; another member's live number is refused, and the previous one stays (the transaction rolls back)
      if (isUniqueViolation(error, "member_contacts_phone_identity")) throw apiError("phone_taken");
      throw error;
    }
    await audit(trx, {
      action: "member.contact_added",
      actor: { type: "member", id: locked.id },
      target: { type: "member", id: locked.id },
      ...requestOrigin(request),
      // which kind and which rows, never the value
      details: { kind: body.kind, contactId: added.id, replacedContactId: previous?.id ?? null },
    });
    return added;
  });

  return { contact: toContactView(contact), member: await memberViewNow(ctx, member.id, now) };
};

/** `DELETE /me/contacts/:id`. The member's own live contact, or `404`: somebody else's is not found, like one that never was. */
export const removeContact: Handler<"me.removeContact"> = async ({ member, params, ctx, now, request }) => {
  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    // 0016: the phone of an account without a password is its only door; it can be replaced, never removed
    if (locked.password_hash === null) {
      const door = await trx.selectFrom("member_contacts").select("kind").where("id", "=", params.id).where("member_id", "=", locked.id).where("removed_at", "is", null).executeTakeFirst();
      if (door?.kind === "phone") throw apiError("forbidden", { message: "The phone is the door of this account: change it, do not remove it.", details: { reason: "phone_is_door" } });
    }
    const removed = await trx
      .updateTable("member_contacts")
      .set({ removed_at: now })
      .where("id", "=", params.id)
      .where("member_id", "=", locked.id)
      .where("removed_at", "is", null)
      .returning(["id", "kind"])
      .executeTakeFirst();
    if (!removed) throw apiError("not_found");
    await audit(trx, {
      action: "member.contact_removed",
      actor: { type: "member", id: locked.id },
      target: { type: "member", id: locked.id },
      ...requestOrigin(request),
      details: { kind: removed.kind, contactId: removed.id },
    });
  });
};
