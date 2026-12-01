import { RULE_VERSION, stampFreshUntil, type StampFamily } from "@/src/data/rules";

import { withSavepoint, type Queryable, type Trx } from "../db/tx";
import type { StampRow } from "../db/types";
import { pgCode } from "../lib/errors";

/**
 * Stamps: the first times in the logbook. A stamp is never spent and never erased; a reversal
 * marks it `revoked_at`. The same first time counts again twelve months later.
 */

export type StampGrant = {
  memberId: string;
  family: StampFamily;
  /** `place:calle-93`, `welcome:1`. Build it with `placeStampKey` / `welcomeStampKey` from the rules. */
  key: string;
  storeId?: string | null;
  purchaseId?: string | null;
  labelArgs?: Record<string, string>;
  now: Date;
};

/**
 * Grants the stamp unless the member already holds a live, still-fresh one with that key.
 * Returns the new row, or null when it was not a first time. Call inside `withMemberLock`;
 * the exclusion constraint on `stamps` is the net under a race.
 */
export async function grantStamp(trx: Trx, grant: StampGrant): Promise<StampRow | null> {
  const existing = await trx
    .selectFrom("stamps")
    .select("id")
    .where("member_id", "=", grant.memberId)
    .where("stamp_key", "=", grant.key)
    .where("revoked_at", "is", null)
    .where("fresh_until", ">", grant.now)
    .executeTakeFirst();
  if (existing) return null;
  try {
    // a savepoint, so an exclusion violation does not poison the caller's transaction
    return await withSavepoint(trx, () =>
      trx
        .insertInto("stamps")
        .values({
          member_id: grant.memberId,
          family: grant.family,
          stamp_key: grant.key,
          label_args: JSON.stringify(grant.labelArgs ?? {}),
          store_id: grant.storeId ?? null,
          purchase_id: grant.purchaseId ?? null,
          earned_at: grant.now,
          fresh_until: stampFreshUntil(grant.now),
          rule_version: RULE_VERSION,
        })
        .returningAll()
        .executeTakeFirstOrThrow(),
    );
  } catch (error) {
    if (pgCode(error) === "23P01") return null;
    throw error;
  }
}

/** Every stamp that counts for the level and the logbook: all that were not revoked, newest first. */
export function liveStamps(db: Queryable, memberId: string): Promise<StampRow[]> {
  return db
    .selectFrom("stamps")
    .selectAll()
    .where("member_id", "=", memberId)
    .where("revoked_at", "is", null)
    .orderBy("earned_at", "desc")
    .orderBy("id", "desc")
    .execute();
}
