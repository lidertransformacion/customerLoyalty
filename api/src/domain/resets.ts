import type { ResetChecks } from "@/src/contract/api";
import { RESETS_PER_STAFF_PER_DAY, RESET_CODE_ATTEMPTS, RESET_CODE_MINUTES, RESET_MEMBER_COOLDOWN_HOURS } from "@/src/data/rules";

import type { Trx } from "../db/tx";
import type { MemberRow } from "../db/types";
import { codesMatch, randomCode, resetCodeHash } from "../lib/codes";
import { apiError } from "../lib/errors";
import { addHours, addMinutes } from "../lib/time";

/**
 * The counter-issued password reset, both halves in one file because two modules must agree on
 * every detail of it: the counter module issues the code (`POST /counter/password-resets`) and
 * the auth module redeems it (`POST /auth/password-reset/consume`). Same key, same limits, same
 * clock, or no code would ever match.
 *
 * What stays with the callers: the audit row, and after a successful redeem the new password,
 * closing every session and `redemptions_frozen_until = now + RESET_FREEZE_HOURS`.
 */

type CodeKeys = { passwordPepper: Buffer };

export type IssuedReset = { id: string; code: string; expiresAt: Date };

/**
 * Issues a single-use code for a member. Call with the member locked (`withMemberLock` or
 * `lockMember`). The staff member's own row is locked here first thing, so "three a day" is
 * counted by one request at a time: without it two requests of one lead for two different members
 * hold two different member locks, both read "two so far" and both issue.
 * LOCK ORDER for callers that also lock the staff row themselves: the staff row, then the member.
 * - `422 checks_incomplete` unless the lead ticked all three checks.
 * - `429 reset_limit` after `RESETS_PER_STAFF_PER_DAY` codes by this staff member in 24 hours
 *   (`details.limit: "staff_daily"`), or when a reset of this member was USED in the last
 *   `RESET_MEMBER_COOLDOWN_HOURS` (`details.limit: "member_cooldown"`); `retryAfter` either way. A code that
 *   ran out unused does not count against the member: the person at the counter who mistyped it
 *   must be able to get another. It does count against the staff member's three.
 * An earlier code that is still open is cancelled: only the newest one works.
 */
export async function issuePasswordReset(
  trx: Trx,
  input: { member: Pick<MemberRow, "id">; staffId: string; storeId: string | null; checks: ResetChecks; keys: CodeKeys; now: Date },
): Promise<IssuedReset> {
  const { member, staffId, storeId, checks, keys, now } = input;
  if (!(checks.originalDocument === true && checks.photoMatches === true && checks.nameMatches === true)) {
    throw apiError("checks_incomplete");
  }
  // NO KEY: a purchase by this person, whose foreign key only needs the key to stay, does not wait
  await trx.selectFrom("staff_users").select("id").where("id", "=", staffId).forNoKeyUpdate().executeTakeFirst();
  const dayAgo = addHours(now, -24);
  const byStaff = await trx
    .selectFrom("password_resets")
    .select((eb) => [eb.fn.countAll<string>().as("n"), eb.fn.min("created_at").as("oldest")])
    .where("issued_by", "=", staffId)
    .where("created_at", ">", dayAgo)
    .executeTakeFirstOrThrow();
  if (Number(byStaff.n) >= RESETS_PER_STAFF_PER_DAY) {
    const until = byStaff.oldest ? addHours(byStaff.oldest, 24) : addHours(now, 24);
    throw apiError("reset_limit", { retryAfter: Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000)), details: { limit: "staff_daily" } });
  }
  const used = await trx
    .selectFrom("password_resets")
    .select("used_at")
    .where("member_id", "=", member.id)
    .where("used_at", ">", addHours(now, -RESET_MEMBER_COOLDOWN_HOURS))
    .orderBy("used_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (used?.used_at) {
    const until = addHours(used.used_at, RESET_MEMBER_COOLDOWN_HOURS);
    throw apiError("reset_limit", { retryAfter: Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000)), details: { limit: "member_cooldown" } });
  }

  await trx
    .updateTable("password_resets")
    .set({ cancelled_at: now })
    .where("member_id", "=", member.id)
    .where("used_at", "is", null)
    .where("cancelled_at", "is", null)
    .execute();

  const code = randomCode(8);
  const expiresAt = addMinutes(now, RESET_CODE_MINUTES);
  const row = await trx
    .insertInto("password_resets")
    .values({
      member_id: member.id,
      code_hash: resetCodeHash(keys, code),
      issued_by: staffId,
      store_id: storeId,
      checks: JSON.stringify(checks),
      created_at: now,
      expires_at: expiresAt,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: row.id, code, expiresAt };
}

export type RedeemedReset = { ok: true; resetId: string; issuedBy: string } | { ok: false };

/**
 * Checks the code a member typed and, when it is right, burns it. Call inside `withMemberLock`.
 * Every refusal is the same `{ ok: false }` (the route answers `400 reset_code_invalid` for all
 * of them, and for an unknown cedula too): no open code, expired, attempts used up, wrong code.
 *
 * A wrong guess is counted on the row. That count must SURVIVE the refusal, so this returns
 * instead of throwing: let the transaction commit, then answer `reset_code_invalid`.
 */
export async function redeemPasswordReset(trx: Trx, member: Pick<MemberRow, "id">, code: string, keys: CodeKeys, now: Date): Promise<RedeemedReset> {
  const open = await trx
    .selectFrom("password_resets")
    .selectAll()
    .where("member_id", "=", member.id)
    .where("used_at", "is", null)
    .where("cancelled_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!open || open.expires_at <= now || open.attempts >= RESET_CODE_ATTEMPTS) return { ok: false };
  if (!codesMatch(open.code_hash, resetCodeHash(keys, code))) {
    await trx.updateTable("password_resets").set((eb) => ({ attempts: eb("attempts", "+", 1) })).where("id", "=", open.id).execute();
    return { ok: false };
  }
  await trx.updateTable("password_resets").set({ used_at: now }).where("id", "=", open.id).execute();
  return { ok: true, resetId: open.id, issuedBy: open.issued_by };
}
