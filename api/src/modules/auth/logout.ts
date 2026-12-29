import { withTransaction } from "../../db/tx";
import { endSession, requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";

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
