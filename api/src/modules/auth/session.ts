import type { FastifyReply, FastifyRequest } from "fastify";

import type { Trx } from "../../db/tx";
import { openMemberSession, retireCookieSession } from "../../http/auth";

/**
 * Signs a member in on this phone, inside the transaction that created or verified the account.
 *
 * If the phone already carried a member session (somebody else's on a shared phone, or the same
 * person signing in again) that session is closed first: the new cookie overwrites the old one in
 * the browser, and a session nobody holds a cookie for should not stay alive for ninety days.
 *
 * The cookie is not on the answer yet: `openMemberSession` holds it until the handler returns
 * (`commitSessionCookies` in `http/route.ts`), so a transaction that rolls back leaves neither a
 * session nor a cookie.
 */
export async function signInOnThisPhone(trx: Trx, request: FastifyRequest, reply: FastifyReply, memberId: string, now: Date): Promise<string> {
  await retireCookieSession(trx, request, "member", now);
  return openMemberSession(request, reply, memberId, trx);
}
