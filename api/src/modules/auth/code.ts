import { withMemberLock, withTransaction } from "../../db/tx";
import { findMemberByPhone } from "../../domain/members";
import { maskContact } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { checkCode, issuePhoneProof, readPhone, sendCode } from "../../otp/service";
import { memberViewNow } from "../me/view";
import { signInOnThisPhone } from "./session";

/**
 * The door (29-Dec, Twilio Verify): the only way a member gets in or starts an account.
 *
 * `POST /auth/code`: the number as typed and the selector's country. The human check first when
 * it is on (`TURNSTILE_*`), then `otp/service.ts` reads the number, refuses a country the house
 * does not send to, counts the request and asks the sender. The answer is the same whether or
 * not the number has an account: nothing to learn from a phone.
 *
 * `POST /auth/code/login`: the number and the six digits. The throttle gates the guess, the
 * sender judges it; only `approved` goes on. Then one of two things: the number has an active
 * account, and this phone signs in (the number is marked verified: it just proved it receives
 * what the house sends); or no account has it, and the answer is a short-lived, single-use proof
 * the sign-up must carry (`auth.signup`). No code, no account; no proof, no sign-up.
 */

export const requestLoginCode: Handler<"auth.codeRequest"> = async ({ body, ctx, now, request }) => {
  if (!ctx.otp) throw apiError("login_code_unavailable");
  // the human check, before anything is counted or sent; without the keys there is none
  if (ctx.turnstile) {
    const token = body.turnstileToken;
    if (!token || !(await ctx.turnstile.verify({ token, ip: request.ip }))) throw apiError("captcha_failed");
  }
  const phone = readPhone(ctx, body.phone, body.country);
  // the account behind the number, if any: only so the audit row names it; the answer does not change
  const found = await findMemberByPhone(ctx.db, phone.e164);
  const sent = await sendCode(ctx, {
    phone,
    purpose: "login",
    memberId: found?.member.id ?? null,
    locale: body.locale ?? "es",
    ip: request.ip,
    requestId: request.id,
    now,
    log: request.log,
  });
  return {
    phone: phone.e164,
    sentTo: maskContact("phone", phone.e164),
    channel: sent.receipt.channel,
    expiresAt: sent.expiresAt.toISOString(),
    resendAfter: sent.resendAfter,
  };
};

export const loginWithCode: Handler<"auth.codeLogin"> = async ({ body, ctx, now, request, reply }) => {
  const phone = readPhone(ctx, body.phone, body.country);
  const origin = requestOrigin(request);
  try {
    await checkCode(ctx, { phone, code: body.code, ip: request.ip, now });
  } catch (error) {
    // every refused sign-in leaves its line; the number is never written
    await withTransaction(ctx.db, (trx) => audit(trx, { action: "member.login_failed", actor: { type: "member", id: null }, ...origin, details: { method: "code" }, at: now }));
    throw error;
  }

  const found = await findMemberByPhone(ctx.db, phone.e164);
  if (!found) {
    // no account has this number: the phone proved itself, the sign-up may go on
    const proof = await issuePhoneProof(ctx, ctx.db, { phone, ip: request.ip, now });
    return { outcome: "new_phone", phone: phone.e164, phoneProof: proof.token, expiresAt: proof.expiresAt.toISOString() };
  }

  const outcome = await withMemberLock(ctx.db, found.member.id, async (trx, locked) => {
    // the number received the code: it is verified from now on
    await trx.updateTable("member_contacts").set({ verified_at: now }).where("id", "=", found.contact.id).where("verified_at", "is", null).execute();
    await audit(trx, { action: "member.phone_verified", actor: { type: "member", id: locked.id }, target: { type: "member", id: locked.id }, ...origin, details: { contactId: found.contact.id, via: "login" }, at: now });
    if (locked.status !== "active") return { suspended: true as const };
    const sessionId = await signInOnThisPhone(trx, request, reply, locked.id, now);
    await audit(trx, { action: "member.login", actor: { type: "member", id: locked.id }, target: { type: "session", id: sessionId }, ...origin, details: { method: "code" }, at: now });
    return { suspended: false as const };
  });
  if (outcome.suspended) throw apiError("account_suspended");
  return { outcome: "signed_in", member: await memberViewNow(ctx, found.member.id, now) };
};
