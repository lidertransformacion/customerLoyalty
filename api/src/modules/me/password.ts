import { withMemberLock } from "../../db/tx";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField } from "../../lib/errors";
import { assertPasswordAcceptable } from "../../lib/password";
import { beginAttempt, clearThrottle, throttleSubject } from "../../lib/ratelimit";
import { revokeAllSessions } from "../../lib/session";

/**
 * `POST /me/password`: the signed-in member, with their current password. Their other sessions
 * are closed; the one that made the change stays.
 *
 * A wrong current password is `401 invalid_credentials`, the contract's one code for a wrong
 * password. The guesses are slowed per member (no address in the subject: only somebody holding
 * this member's session can reach the route, so there is no stranger to keep apart from the
 * owner), on top of the per-IP bucket the route is already in.
 */
export const changePassword: Handler<"me.changePassword"> = async ({ member, body, ctx, now, request }) => {
  // judged before anything is hashed: these answers say nothing about the current password.
  // Nobody has the digits of the cedula any more, so "not built from the cedula" is asked of the keyed hash.
  // an account without a password (0016, its door is its phone) has nothing to change here
  if (member.row.password_hash === null) throw apiError("invalid_credentials");
  assertPasswordAcceptable(body.newPassword, member.row.cedula_hmac ? { account: { key: ctx.env.cedulaHmacKey, hmac: member.row.cedula_hmac } } : {});
  // the same rule as the staff change: a change that changes nothing is a mistake in the form
  if (body.newPassword.normalize("NFC") === body.currentPassword.normalize("NFC")) throw invalidField("newPassword");

  const subject = throttleSubject(ctx.env.cedulaHmacKey, "password_change", "member", member.id);
  await beginAttempt(ctx.db, subject, "password_change", now);
  if (!(await ctx.hasher.verify(body.currentPassword, member.row.password_hash))) throw apiError("invalid_credentials");

  // outside the transaction: a hash must not hold the member's row
  const passwordHash = await ctx.hasher.hash(body.newPassword);

  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    // the password that was verified must still be the one on file (a reset or another change may have landed meanwhile)
    if (locked.password_hash !== member.row.password_hash) throw apiError("invalid_credentials");
    await trx.updateTable("members").set({ password_hash: passwordHash, password_changed_at: now }).where("id", "=", locked.id).execute();
    const sessionsClosed = await revokeAllSessions(trx, { memberId: locked.id }, "password_changed", now, member.sessionId);
    await audit(trx, {
      action: "member.password_changed",
      actor: { type: "member", id: locked.id },
      target: { type: "member", id: locked.id },
      ...requestOrigin(request),
      details: { sessionsClosed },
    });
  });
  await clearThrottle(ctx.db, subject);
};
