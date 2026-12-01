import { normaliseCedula } from "@/src/data/rules";

import type { Trx } from "../db/tx";
import type { IdentityVerifiedVia, MemberRow } from "../db/types";
import { cedulaHmac } from "../lib/cedula";

/**
 * Verification level 2, whichever way it was reached (schema 11):
 *   - `provider`: an identity check at a provider (document + liveness), `modules/identity`;
 *   - `in_person`: a lead or an admin with the physical cédula, `counter.identityInPerson`.
 *
 * Both compare a document's number with the account the same way the sign-up stored it: the keyed
 * hash `cedulaHmac` (CEDULA_HMAC_KEY), never the number in clear.
 */

/**
 * Which of the numbers read off a document (the provider's document and personal numbers, in that
 * order) hashes to the account's `cedula_hmac`. `readable` is false when none could be a cédula.
 * The digits never leave this function except as the last four of the one compared.
 */
export function documentMatchesMember(
  key: Buffer,
  numbers: readonly (string | null | undefined)[],
  member: Pick<MemberRow, "cedula_hmac">,
): { present: boolean; matched: boolean; last4: string | null } {
  const given = numbers.filter((value): value is string => typeof value === "string" && value.trim() !== "");
  if (given.length === 0) return { present: false, matched: false, last4: null };
  const digits = given.map((value) => normaliseCedula(value)).filter((value): value is string => value !== null);
  for (const candidate of digits) {
    const hmac = cedulaHmac(key, candidate);
    if (hmac.length === member.cedula_hmac.length && hmac.equals(member.cedula_hmac)) return { present: true, matched: true, last4: candidate.slice(-4) };
  }
  const shown = (digits[0] ?? given[0] ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "").slice(-4);
  return { present: true, matched: false, last4: shown || null };
}

/**
 * Sets level 2 on a member locked by the caller. Never lowers a level and never rewrites how an
 * earlier level 2 was reached: returns false when the member was already at 2.
 */
export async function raiseToLevelTwo(trx: Trx, member: Pick<MemberRow, "id" | "verification_level">, via: IdentityVerifiedVia, now: Date): Promise<boolean> {
  if (member.verification_level >= 2) return false;
  await trx
    .updateTable("members")
    .set({ verification_level: 2, identity_verified_at: now, identity_verified_via: via })
    .where("id", "=", member.id)
    .where("verification_level", "<", 2)
    .execute();
  return true;
}
