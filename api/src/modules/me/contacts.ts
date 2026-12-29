import { normaliseContact } from "@/src/data/rules";

import { withMemberLock } from "../../db/tx";
import type { ContactRow } from "../../db/types";
import { maskContact, toContactView } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField, isUniqueViolation } from "../../lib/errors";
import { checkCode, readPhone, sendCode } from "../../otp/service";
import { assertFreshSession } from "./reauth";
import { memberViewNow } from "./view";

/**
 * The member's contacts. An email helps reach them and is stored unverified. A phone is the door
 * of the account (0016; the only door since 29-Dec), so it changes hands only with the code it
 * just received: `POST /me/contacts/phone/code` sends one to the NEW number (the same counts as
 * at the door, no human check: the session is one), and `POST /me/contacts` with `kind: "phone"`
 * carries the number and the code. The sender judges the code; only `approved` stores the number,
 * verified. Both steps need a FRESH session (`assertFreshSession`): signed in, or re-confirmed
 * with a code to the current number, within `PHONE_CHANGE_FRESH_MINUTES`; a session stolen
 * from an open phone is not enough to take the account along (`403 reauth_required`). One live contact per kind; the full value goes in and never comes back out (every
 * view masks it, and neither the audit log nor the request log sees it).
 */

/** The email as the table's check wants it: `normaliseContact` of `src/data/rules.ts`, trimmed, lower case. Phones are read by `otp/service.ts`. */
export { normaliseContact };

/** `POST /me/contacts/phone/code`: a code to a new mobile for this account. */
export const requestPhoneCode: Handler<"me.phoneCodeRequest"> = async ({ member, body, ctx, now, request }) => {
  const phone = readPhone(ctx, body.phone, body.country);
  await assertFreshSession(ctx, member, now);
  const sent = await sendCode(ctx, { phone, purpose: "contact", memberId: member.id, locale: body.locale ?? member.row.locale, ip: request.ip, requestId: request.id, now, log: request.log });
  return { phone: phone.e164, sentTo: maskContact("phone", phone.e164), channel: sent.receipt.channel, expiresAt: sent.expiresAt.toISOString(), resendAfter: sent.resendAfter };
};

/** `POST /me/contacts`. Replaces the previous contact of that kind; the same value again changes nothing. */
export const addContact: Handler<"me.addContact"> = async ({ member, body, ctx, now, request }) => {
  let value: string;
  let verified = false;
  if (body.kind === "phone") {
    const phone = readPhone(ctx, body.value, undefined, "value");
    await assertFreshSession(ctx, member, now);
    // the sender judges the code before anything is written; a wrong one stores nothing
    await checkCode(ctx, { phone, code: body.code, ip: request.ip, now });
    value = phone.e164;
    verified = true;
  } else {
    const email = normaliseContact("email", body.value);
    if (!email) throw invalidField("value");
    value = email;
  }

  const contact = await withMemberLock(ctx.db, member.id, async (trx, locked): Promise<ContactRow> => {
    const previous = await trx
      .selectFrom("member_contacts")
      .selectAll()
      .where("member_id", "=", locked.id)
      .where("kind", "=", body.kind)
      .where("removed_at", "is", null)
      .executeTakeFirst();
    if (previous?.value === value) {
      if (verified && previous.verified_at === null) {
        // the same number, now proven: it stays, verified
        await trx.updateTable("member_contacts").set({ verified_at: now }).where("id", "=", previous.id).execute();
        await audit(trx, { action: "member.phone_verified", actor: { type: "member", id: locked.id }, target: { type: "member", id: locked.id }, ...requestOrigin(request), details: { contactId: previous.id, via: "contact" }, at: now });
        return { ...previous, verified_at: now };
      }
      return previous;
    }
    if (previous) await trx.updateTable("member_contacts").set({ removed_at: now }).where("id", "=", previous.id).execute();

    let added: ContactRow;
    try {
      added = await trx
        .insertInto("member_contacts")
        .values({ member_id: locked.id, kind: body.kind, value, verified_at: verified ? now : null, created_at: now })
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
      details: { kind: body.kind, contactId: added.id, replacedContactId: previous?.id ?? null, verified },
    });
    if (verified) {
      await audit(trx, { action: "member.phone_verified", actor: { type: "member", id: locked.id }, target: { type: "member", id: locked.id }, ...requestOrigin(request), details: { contactId: added.id, via: "contact" }, at: now });
    }
    return added;
  });

  return { contact: toContactView(contact), member: await memberViewNow(ctx, member.id, now) };
};

/** `DELETE /me/contacts/:id`. The member's own live contact, or `404`: somebody else's is not found, like one that never was. */
export const removeContact: Handler<"me.removeContact"> = async ({ member, params, ctx, now, request }) => {
  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    // the phone is the door of the account (29-Dec: of every account): it can be replaced, never removed
    const door = await trx.selectFrom("member_contacts").select("kind").where("id", "=", params.id).where("member_id", "=", locked.id).where("removed_at", "is", null).executeTakeFirst();
    if (door?.kind === "phone") throw apiError("forbidden", { message: "The phone is the door of this account: change it, do not remove it.", details: { reason: "phone_is_door" } });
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
