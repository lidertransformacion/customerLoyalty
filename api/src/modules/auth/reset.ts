import { RESET_FREEZE_HOURS } from "@/src/data/rules";

import { withMemberLock } from "../../db/tx";
import { findMemberByCedula } from "../../domain/members";
import { redeemPasswordReset } from "../../domain/resets";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, isApiError } from "../../lib/errors";
import { ipPrefix } from "../../lib/ip";
import { assertPasswordAcceptable } from "../../lib/password";
import { beginAttempt, clearThrottle, throttleSubject } from "../../lib/ratelimit";
import { revokeAllSessions } from "../../lib/session";
import { addHours } from "../../lib/time";
import { memberViewNow } from "../me/view";
import { loginSubject } from "./login";
import { signInOnThisPhone } from "./session";

type Outcome = { ok: false } | { ok: true; suspended: boolean };

/**
 * `POST /auth/password-reset/consume`: the member types their cedula, the code the lead read out
 * at the counter and a new password.
 *
 * One answer, `400 reset_code_invalid`, for an unknown cedula, no open code, an expired one, one
 * with its attempts used up and a wrong one, and the same work for all of them: the gate, then
 * the hash of the new password, then the look at the code. Only the password policy answers
 * before that, and it depends on nothing but what was typed.
 *
 * A right code sets the password, closes every session the member had, rests redemptions for
 * `RESET_FREEZE_HOURS` (a reset is the one way somebody at the counter could take an account
 * over; a day gives the owner time to notice) and signs in on this phone.
 */
export const consumePasswordReset: Handler<"auth.passwordResetConsume"> = async ({ body, ctx, now, request, reply }) => {
  const { member, hmac } = await findMemberByCedula(ctx.db, ctx.env.cedulaHmacKey, body.cedula);

  assertPasswordAcceptable(body.newPassword, { cedula: body.cedula });

  // guesses at the code are slowed like guesses at a password, on top of the five tries the code itself allows
  const subject = throttleSubject(ctx.env.cedulaHmacKey, "password_reset", hmac.toString("hex"), ipPrefix(request.ip));
  await beginAttempt(ctx.db, subject, "password_reset", now);

  // hashed for every attempt, right or wrong, member or not: the time taken says nothing
  const passwordHash = await ctx.hasher.hash(body.newPassword);
  if (!member) throw apiError("reset_code_invalid");

  let outcome: Outcome;
  try {
    outcome = await withMemberLock(ctx.db, member.id, async (trx, locked): Promise<Outcome> => {
      const redeemed = await redeemPasswordReset(trx, locked, body.code, { passwordPepper: ctx.env.passwordPepper }, now);
      // not a throw: the wrong guess was counted on the code and that count must commit
      if (!redeemed.ok) return { ok: false };

      const frozenUntil = addHours(now, RESET_FREEZE_HOURS);
      await trx
        .updateTable("members")
        .set({ password_hash: passwordHash, password_changed_at: now, redemptions_frozen_until: frozenUntil })
        .where("id", "=", locked.id)
        .execute();
      const sessionsClosed = await revokeAllSessions(trx, { memberId: locked.id }, "password_reset", now);

      const suspended = locked.status !== "active";
      // a suspended member gets the new password and no session: they are told why below
      const sessionId = suspended ? null : await signInOnThisPhone(trx, request, reply, locked.id, now);

      await audit(trx, {
        action: "member.password_reset_consumed",
        actor: { type: "member", id: locked.id },
        target: { type: "member", id: locked.id },
        ...requestOrigin(request),
        details: {
          resetId: redeemed.resetId,
          issuedById: redeemed.issuedBy,
          sessionsClosed,
          sessionId,
          redemptionsFrozenUntil: frozenUntil.toISOString(),
        },
      });
      return { ok: true, suspended };
    });
  } catch (error) {
    // the account was deleted between the lookup and the lock: still the one answer
    if (isApiError(error) && error.code === "member_not_found") throw apiError("reset_code_invalid");
    throw error;
  }

  if (!outcome.ok) throw apiError("reset_code_invalid");

  // the right code: the slate is clean, for the code and for the sign-ins that failed before it
  await clearThrottle(ctx.db, subject);
  await clearThrottle(ctx.db, loginSubject(ctx, hmac, request.ip));

  if (outcome.suspended) throw apiError("account_suspended");
  return { member: await memberViewNow(ctx, member.id, now) };
};
