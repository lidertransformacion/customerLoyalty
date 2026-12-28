import { withTransaction } from "../../db/tx";
import { findMemberByCedula } from "../../domain/members";
import { endSession, requestOrigin } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { ipPrefix } from "../../lib/ip";
import { beginAttempt, clearThrottle, throttleSubject } from "../../lib/ratelimit";
import { memberViewNow } from "../me/view";
import { signInOnThisPhone } from "./session";

/**
 * The throttle row of a member sign-in: this cedula from this network. A stranger hammering
 * somebody's cedula from elsewhere slows only themselves, never the owner at home.
 */
export function loginSubject(ctx: AppContext, cedulaHmac: Buffer, ip: string | undefined): Buffer {
  return throttleSubject(ctx.env.cedulaHmacKey, "member_login", cedulaHmac.toString("hex"), ipPrefix(ip));
}

/**
 * `POST /auth/login`. An unknown cedula and a wrong password are the same answer after the same
 * work: the gate, one password verification (a dummy one when there is no account), `401
 * invalid_credentials`. Nothing ever locks an account; repeated wrong guesses only wait longer.
 *
 * A suspended member is told so, but only after the right password: the cedula alone must not
 * reveal that an account exists, let alone its state. A deleted account is nobody.
 */
export const login: Handler<"auth.login"> = async ({ body, ctx, now, request, reply }) => {
  const { member, hmac } = await findMemberByCedula(ctx.db, ctx.env.cedulaHmacKey, body.cedula);
  const subject = loginSubject(ctx, hmac, request.ip);

  // the gate and the count, in one statement, BEFORE the hash
  await beginAttempt(ctx.db, subject, "member_login", now);

  // an account without a password (0016, its door is its phone) is refused like an unknown cedula, after the same work
  const right = member?.password_hash ? await ctx.hasher.verify(body.password, member.password_hash) : await ctx.hasher.verifyDummy(body.password);
  if (!member || !right) {
    // Every refused sign-in leaves its line, account or not (the staff sign-in does the same):
    // the two cases cost the same work, and guessing at cedulas nobody has shows in the log too.
    // The member is named only when there is one; the typed cedula is never written.
    await audit(ctx.db, {
      action: "member.login_failed",
      actor: { type: "member", id: null },
      ...(member ? { target: { type: "member", id: member.id } as const } : {}),
      ...requestOrigin(request),
    });
    throw apiError("invalid_credentials");
  }
  await clearThrottle(ctx.db, subject);

  if (member.status !== "active") throw apiError("account_suspended");

  // yesterday's parameters: store the hash again with today's, now that the password is in hand
  if (member.password_hash && ctx.hasher.needsRehash(member.password_hash)) {
    try {
      const rehashed = await ctx.hasher.hash(body.password);
      await ctx.db
        .updateTable("members")
        .set({ password_hash: rehashed })
        .where("id", "=", member.id)
        .where("password_hash", "=", member.password_hash)
        .execute();
    } catch {
      // the sign-in stands; the next one tries again
    }
  }

  await withTransaction(ctx.db, async (trx) => {
    const sessionId = await signInOnThisPhone(trx, request, reply, member.id, now);
    await audit(trx, {
      action: "member.login",
      actor: { type: "member", id: member.id },
      target: { type: "session", id: sessionId },
      ...requestOrigin(request),
    });
  });

  return { member: await memberViewNow(ctx, member.id, now) };
};

/** `POST /auth/logout`. Always 204: closing a session that is not there is not an error. */
export const logout: Handler<"auth.logout"> = async ({ ctx, request, reply }) => {
  // one transaction, as the staff sign-out: a session is never closed without its line
  await withTransaction(ctx.db, async (trx) => {
    const session = await endSession(request, reply, "member", { reason: "logout", db: trx });
    if (!session?.member_id) return;
    await audit(trx, {
      action: "member.logout",
      actor: { type: "member", id: session.member_id },
      target: { type: "member", id: session.member_id },
      ...requestOrigin(request),
      details: { sessionId: session.id },
    });
  });
};
