import { LOGIN_CODE_ATTEMPTS, LOGIN_CODE_LENGTH, LOGIN_CODE_MINUTES, normaliseContact } from "@/src/data/rules";

import { withMemberLock, withTransaction } from "../../db/tx";
import { findMemberByPhone } from "../../domain/members";
import { maskContact } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { codesMatch, loginCodeHash, randomDigits } from "../../lib/codes";
import { apiError, invalidField } from "../../lib/errors";
import { ipPrefix } from "../../lib/ip";
import { beginAttempt, clearThrottle, throttleSubject } from "../../lib/ratelimit";
import { addMinutes } from "../../lib/time";
import { memberViewNow } from "../me/view";
import { signInOnThisPhone } from "./session";

/**
 * The sign-in by phone (21-Dec, Felipe): an account with a phone and no password signs in on
 * another phone with a code sent to its number.
 *
 * `POST /auth/code`: the number as typed. The answer is the same whether or not the number has an
 * account (nothing to learn from a phone), and the same work: the gate first. For an account, the
 * previous open code is cancelled, the new one is stored hashed under the password pepper (like a
 * counter reset code) and sent AFTER the commit by the configured sender; without one the route
 * answers `503 login_code_unavailable` before anything else, and the app says the counter helps.
 *
 * `POST /auth/code/login`: the number and the code. One answer, `400 login_code_invalid`, for an
 * unknown number, no open code, an expired one, one with its tries used up and a wrong one. A
 * wrong guess is counted on the code (`LOGIN_CODE_ATTEMPTS`) and in the throttle (progressive
 * delay, as for a password). The right code signs in on this phone and marks the number verified:
 * the phone just proved it receives what the house sends.
 */

/** The throttle row: this number from this network, so a stranger slows only themselves. */
function codeSubject(ctx: AppContext, phone: string, ip: string | undefined): Buffer {
  return throttleSubject(ctx.env.cedulaHmacKey, "login_code", phone, ipPrefix(ip));
}

function requirePhone(input: string): string {
  const phone = normaliseContact("phone", input);
  if (!phone) throw invalidField("phone");
  return phone;
}

export const requestLoginCode: Handler<"auth.codeRequest"> = async ({ body, ctx, now, request }) => {
  const phone = requirePhone(body.phone);
  const sender = ctx.loginCodes;
  if (!sender) throw apiError("login_code_unavailable");

  // the gate and the count, in one statement: asking for codes is slowed like guessing passwords
  const subject = codeSubject(ctx, phone, request.ip);
  await beginAttempt(ctx.db, subject, "login_code", now);

  const expiresAt = addMinutes(now, LOGIN_CODE_MINUTES);
  const found = await findMemberByPhone(ctx.db, phone);
  if (found && found.member.status === "active") {
    const code = randomDigits(LOGIN_CODE_LENGTH);
    const origin = requestOrigin(request);
    await withMemberLock(ctx.db, found.member.id, async (trx, locked) => {
      // only the newest code works
      await trx.updateTable("login_codes").set({ cancelled_at: now }).where("member_id", "=", locked.id).where("used_at", "is", null).where("cancelled_at", "is", null).execute();
      const row = await trx
        .insertInto("login_codes")
        .values({
          member_id: locked.id,
          contact_id: found.contact.id,
          code_hash: loginCodeHash({ passwordPepper: ctx.env.passwordPepper }, code),
          channel: sender.channel,
          created_at: now,
          expires_at: expiresAt,
          ip_prefix: origin.ipPrefix,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await audit(trx, {
        action: "member.login_code_sent",
        actor: { type: "member", id: null },
        target: { type: "member", id: locked.id },
        ...origin,
        // which code row and how it travelled; never the number, never the code
        details: { loginCodeId: row.id, channel: sender.channel, expiresAt: expiresAt.toISOString() },
        at: now,
      });
    });
    // after the commit: a code whose hash is not stored is never sent
    try {
      await sender.send({ to: phone, code, expiresAt });
    } catch (error) {
      request.log.warn({ err: error, channel: sender.channel }, "login code not sent");
    }
  }

  return { sentTo: maskContact("phone", phone), channel: sender.channel, expiresAt: expiresAt.toISOString() };
};

type Outcome = { ok: false } | { ok: true; suspended: boolean };

export const loginWithCode: Handler<"auth.codeLogin"> = async ({ body, ctx, now, request, reply }) => {
  const phone = requirePhone(body.phone);
  const subject = codeSubject(ctx, phone, request.ip);
  await beginAttempt(ctx.db, subject, "login_code", now);

  const found = await findMemberByPhone(ctx.db, phone);
  let outcome: Outcome = { ok: false };
  if (found) {
    const typed = loginCodeHash({ passwordPepper: ctx.env.passwordPepper }, body.code);
    outcome = await withMemberLock(ctx.db, found.member.id, async (trx, locked): Promise<Outcome> => {
      const open = await trx
        .selectFrom("login_codes")
        .selectAll()
        .where("member_id", "=", locked.id)
        .where("used_at", "is", null)
        .where("cancelled_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!open || open.expires_at <= now || open.attempts >= LOGIN_CODE_ATTEMPTS) return { ok: false };
      if (!codesMatch(open.code_hash, typed)) {
        // the wrong guess is counted on the code and that count must commit: a return, not a throw
        await trx.updateTable("login_codes").set((eb) => ({ attempts: eb("attempts", "+", 1) })).where("id", "=", open.id).execute();
        return { ok: false };
      }
      await trx.updateTable("login_codes").set({ used_at: now }).where("id", "=", open.id).execute();
      // the number received the code: it is verified from now on
      await trx.updateTable("member_contacts").set({ verified_at: now }).where("id", "=", open.contact_id).where("verified_at", "is", null).execute();
      const suspended = locked.status !== "active";
      if (suspended) return { ok: true, suspended };
      const sessionId = await signInOnThisPhone(trx, request, reply, locked.id, now);
      await audit(trx, {
        action: "member.login",
        actor: { type: "member", id: locked.id },
        target: { type: "session", id: sessionId },
        ...requestOrigin(request),
        details: { method: "code", loginCodeId: open.id },
        at: now,
      });
      return { ok: true, suspended };
    });
  }

  if (!outcome.ok) {
    // every refused sign-in leaves its line, account or not; the number is never written
    await withTransaction(ctx.db, (trx) =>
      audit(trx, {
        action: "member.login_failed",
        actor: { type: "member", id: null },
        ...(found ? { target: { type: "member", id: found.member.id } as const } : {}),
        ...requestOrigin(request),
        details: { method: "code" },
        at: now,
      }),
    );
    throw apiError("login_code_invalid");
  }
  await clearThrottle(ctx.db, subject);
  if (outcome.suspended) throw apiError("account_suspended");
  return { member: await memberViewNow(ctx, found!.member.id, now) };
};
