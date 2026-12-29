import { PHONE_CHANGE_FRESH_MINUTES } from "@/src/data/rules";

import { maskContact } from "../../domain/views";
import { requestOrigin, type AuthedMember } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { parsePhone, type ParsedPhone } from "../../lib/phone";
import { checkCode, sendCode } from "../../otp/service";

/**
 * Proving the session is held by the owner of the phone (29-Dec). The door is the mobile, so
 * changing the mobile is changing the door: a session left open on a lost phone, or copied from
 * it, must not be enough. A session counts as fresh for `PHONE_CHANGE_FRESH_MINUTES` after it
 * was opened (the code was just typed) or after `POST /me/reauth` stamped it with a code sent to
 * the number ON FILE (`POST /me/reauth/code`). The number itself never travels: the server reads
 * it from the live phone contact and answers only its last four digits.
 */

/** The member's live mobile, parsed. `404 not_found` when the account has none (older accounts; none can sign in). */
async function phoneOnFile(ctx: AppContext, memberId: string): Promise<ParsedPhone> {
  const row = await ctx.db
    .selectFrom("member_contacts")
    .select("value")
    .where("member_id", "=", memberId)
    .where("kind", "=", "phone")
    .where("removed_at", "is", null)
    .executeTakeFirst();
  const phone = row ? parsePhone(row.value, ctx.env.otp.allowedCountries[0]) : null;
  if (!phone) throw apiError("not_found", { message: "This account has no mobile on file." });
  return phone;
}

/** Throws `403 reauth_required` unless the session was opened or re-confirmed within `PHONE_CHANGE_FRESH_MINUTES`. */
export async function assertFreshSession(ctx: AppContext, member: Pick<AuthedMember, "sessionId">, now: Date): Promise<void> {
  const session = await ctx.db.selectFrom("sessions").select(["created_at", "reauthenticated_at"]).where("id", "=", member.sessionId).executeTakeFirstOrThrow();
  const latest = Math.max(session.created_at.getTime(), session.reauthenticated_at?.getTime() ?? 0);
  if (latest + PHONE_CHANGE_FRESH_MINUTES * 60_000 <= now.getTime()) throw apiError("reauth_required");
}

/** `POST /me/reauth/code`: a code to the mobile on file. Same counts as at the door; no human check (the session is one). */
export const requestReauthCode: Handler<"me.reauthCodeRequest"> = async ({ member, body, ctx, now, request }) => {
  const phone = await phoneOnFile(ctx, member.id);
  const sent = await sendCode(ctx, { phone, purpose: "reauth", memberId: member.id, locale: body.locale ?? member.row.locale, ip: request.ip, requestId: request.id, now, log: request.log });
  return { phone: phone.e164, sentTo: maskContact("phone", phone.e164), channel: sent.receipt.channel, expiresAt: sent.expiresAt.toISOString(), resendAfter: sent.resendAfter };
};

/** `POST /me/reauth`: the code typed. Right: this session is fresh again. Wrong: nothing changes (`400 login_code_invalid`, slowed). */
export const reauthenticate: Handler<"me.reauth"> = async ({ member, body, ctx, now, request }) => {
  const phone = await phoneOnFile(ctx, member.id);
  await checkCode(ctx, { phone, code: body.code, ip: request.ip, now });
  await ctx.db.updateTable("sessions").set({ reauthenticated_at: now }).where("id", "=", member.sessionId).where("revoked_at", "is", null).execute();
  await audit(ctx.db, {
    action: "member.reauthenticated",
    actor: { type: "member", id: member.id },
    target: { type: "member", id: member.id },
    ...requestOrigin(request),
    // which session was stamped; never the number
    details: { sessionId: member.sessionId },
    at: now,
  });
};
