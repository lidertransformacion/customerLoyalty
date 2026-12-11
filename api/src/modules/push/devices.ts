import { sql } from "kysely";

import type { Handler } from "../../http/route";

/**
 * The phones of a member that may receive a push (schema 15, `push_devices`).
 *
 * One row per token. Registering is an upsert by token, under the caller's session:
 *   - the same member again: `last_seen_at`, platform and version are refreshed, and a revoked row
 *     comes back to life;
 *   - a token another member held (the phone now signed in with another account): the row MOVES to
 *     the caller, with the caller's session. The other member stops getting pushes on that phone at
 *     once. The row is reassigned rather than revoked and copied because the token is UNIQUE: one
 *     phone, one live owner.
 * Unregistering revokes only the caller's own row (`unregistered: false` for a token that is not
 * theirs, or unknown). Nothing is ever deleted; sign-out and closing all sessions revoke through
 * `lib/session.ts`.
 */

/** `PUT /me/push-devices` */
export const registerDevice: Handler<"push.register"> = async ({ ctx, member, body, now }) => {
  const appVersion = body.appVersion ?? null;
  await ctx.db
    .insertInto("push_devices")
    .values({
      member_id: member.id,
      session_id: member.sessionId,
      token: body.token,
      platform: body.platform,
      app_version: appVersion,
      created_at: now,
      last_seen_at: now,
    })
    .onConflict((conflict) =>
      conflict.column("token").doUpdateSet({
        member_id: member.id,
        session_id: member.sessionId,
        platform: body.platform,
        app_version: appVersion,
        last_seen_at: now,
        revoked_at: null,
        revoked_reason: null,
      }),
    )
    .execute();
  return { registered: true };
};

/** `POST /me/push-devices/unregister` */
export const unregisterDevice: Handler<"push.unregister"> = async ({ ctx, member, body, now }) => {
  const result = await ctx.db
    .updateTable("push_devices")
    .set({ revoked_at: sql<Date>`COALESCE(revoked_at, ${now})`, revoked_reason: sql<string>`COALESCE(revoked_reason, 'unregistered')` })
    .where("token", "=", body.token)
    .where("member_id", "=", member.id)
    .executeTakeFirst();
  return { unregistered: Number(result.numUpdatedRows) > 0 };
};
