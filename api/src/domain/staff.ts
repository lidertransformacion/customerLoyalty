import type { StaffRef } from "@/src/contract/api";
import { SETUP_CODE_ATTEMPTS, SETUP_CODE_HOURS } from "@/src/data/rules";

import type { Queryable, Trx } from "../db/tx";
import type { StaffRow } from "../db/types";
import { codesMatch, randomCode, setupCodeHash } from "../lib/codes";
import { apiError } from "../lib/errors";
import { addHours } from "../lib/time";

/**
 * Staff, as other modules need them: the `{ id, name }` every view shows beside an action, and
 * the one-time setup code, which the admin module issues and the staff module redeems.
 */

/** `{ id, name }` for many staff ids in one query. Unknown ids are simply absent. */
export async function staffRefs(db: Queryable, ids: readonly (string | null | undefined)[]): Promise<Map<string, StaffRef>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string"))];
  const refs = new Map<string, StaffRef>();
  if (wanted.length === 0) return refs;
  const rows = await db.selectFrom("staff_users").select(["id", "name"]).where("id", "in", wanted).execute();
  for (const row of rows) refs.set(row.id, { id: row.id, name: row.name });
  return refs;
}

export async function staffRef(db: Queryable, id: string | null | undefined): Promise<StaffRef | null> {
  if (!id) return null;
  return (await staffRefs(db, [id])).get(id) ?? null;
}

type CodeKeys = { passwordPepper: Buffer };

/**
 * A new setup code for a staff account (admin module: create staff, or "lost my password").
 * The password is erased and the person must set their own; the caller closes their sessions.
 * The code is returned once and only its keyed hash is stored.
 */
export async function issueSetupCode(trx: Trx, staffId: string, keys: CodeKeys, now: Date): Promise<{ code: string; expiresAt: Date }> {
  const code = randomCode(8);
  const expiresAt = addHours(now, SETUP_CODE_HOURS);
  const result = await trx
    .updateTable("staff_users")
    .set({
      setup_code_hash: setupCodeHash(keys, code),
      setup_code_expires_at: expiresAt,
      setup_code_attempts: 0,
      password_hash: null,
      must_change_password: true,
    })
    .where("id", "=", staffId)
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) !== 1) throw apiError("not_found");
  return { code, expiresAt };
}

/**
 * Checks the code a person typed against their account and burns it (staff module: first
 * password). Every refusal is the same `400 reset_code_invalid`: wrong, expired, used up or never
 * issued. A wrong guess is counted, and after `SETUP_CODE_ATTEMPTS` the code is dead.
 *
 * Call it in the transaction that sets the new password, with the row already locked
 * (`SELECT … FOR UPDATE`), so two guesses cannot both be "the fifth".
 * The count is committed even though the request fails: the caller must let the transaction
 * commit and throw afterwards, or use `redeemSetupCodeResult` and decide.
 */
export async function redeemSetupCodeResult(trx: Trx, staff: StaffRow, code: string, keys: CodeKeys, now: Date): Promise<boolean> {
  if (!staff.setup_code_hash || !staff.setup_code_expires_at) return false;
  if (staff.setup_code_expires_at <= now || staff.setup_code_attempts >= SETUP_CODE_ATTEMPTS) return false;
  if (!codesMatch(staff.setup_code_hash, setupCodeHash(keys, code))) {
    await trx.updateTable("staff_users").set((eb) => ({ setup_code_attempts: eb("setup_code_attempts", "+", 1) })).where("id", "=", staff.id).execute();
    return false;
  }
  await trx
    .updateTable("staff_users")
    .set({ setup_code_hash: null, setup_code_expires_at: null, setup_code_attempts: 0 })
    .where("id", "=", staff.id)
    .execute();
  return true;
}
