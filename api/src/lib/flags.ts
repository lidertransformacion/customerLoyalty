import { FLAG_DEFAULTS, FLAG_KEYS, isFlagKey, type FlagKey, type Flags } from "@/src/contract/flags";

import type { Db } from "../db/client";
import type { Queryable } from "../db/tx";
import type { FeatureFlagRow } from "../db/types";
import { apiError } from "./errors";
import { systemClock, type Clock } from "./time";

/**
 * Feature flags, read from `feature_flags` and cached for a few seconds, so a switch thrown in
 * the admin panel reaches every request within the cache time without a query per request.
 *
 * A key missing from the table reads as its Monday default (`FLAG_DEFAULTS`); a key in the table
 * that this build does not know is ignored. If the database cannot be read and there is an
 * earlier answer, the earlier answer is served; with no earlier answer the error surfaces.
 */

export const FLAG_CACHE_MS = 10_000;

export type FlagStore = {
  all: () => Promise<Flags>;
  get: (key: FlagKey) => Promise<boolean>;
  /** Throws `403 feature_off` naming the flag. */
  assertOn: (key: FlagKey) => Promise<void>;
  /** Writes the switch through the pool and drops the cache. For tests and scripts: no audit row. */
  set: (key: FlagKey, enabled: boolean, staffId: string | null) => Promise<void>;
  /**
   * Writes the switch inside the caller's transaction, beside its audit row, and returns the row.
   * The cache is NOT touched: call `invalidate()` once the transaction has committed, never
   * before, or a request in between caches the old value again.
   */
  write: (trx: Queryable, key: FlagKey, enabled: boolean, staffId: string | null, at: Date) => Promise<FeatureFlagRow>;
  /** Drops the cache. A load already on its way is not allowed to fill it back with what it read before. */
  invalidate: () => void;
};

export function createFlagStore(db: Db, options: { ttlMs?: number; clock?: Clock } = {}): FlagStore {
  const ttlMs = options.ttlMs ?? FLAG_CACHE_MS;
  const clock = options.clock ?? systemClock;
  let cached: { flags: Flags; at: number } | null = null;
  let loading: Promise<Flags> | null = null;
  // Bumped by every invalidation. A load that started before a switch was thrown may finish
  // after it: its answer is served to whoever was waiting, but it never becomes the cache.
  let generation = 0;

  const load = async (): Promise<Flags> => {
    const startedIn = generation;
    const rows = await db.selectFrom("feature_flags").select(["key", "enabled"]).execute();
    const flags: Flags = { ...FLAG_DEFAULTS };
    for (const row of rows) {
      if (isFlagKey(row.key)) flags[row.key] = row.enabled;
    }
    if (startedIn === generation) cached = { flags, at: clock().getTime() };
    return flags;
  };

  const invalidate = (): void => {
    generation += 1;
    cached = null;
    // the next request starts its own load instead of joining one that began before the change
    loading = null;
  };

  const write: FlagStore["write"] = async (trx, key, enabled, staffId, at) => {
    if (!FLAG_KEYS.includes(key)) throw apiError("not_found");
    return trx
      .insertInto("feature_flags")
      .values({ key, enabled, updated_by: staffId, updated_at: at })
      .onConflict((conflict) => conflict.column("key").doUpdateSet({ enabled, updated_by: staffId, updated_at: at }))
      .returningAll()
      .executeTakeFirstOrThrow();
  };

  const all = async (): Promise<Flags> => {
    if (cached && clock().getTime() - cached.at < ttlMs) return cached.flags;
    // one query for all the requests that arrive while the cache is cold
    if (!loading) {
      const mine: Promise<Flags> = load().finally(() => {
        if (loading === mine) loading = null;
      });
      loading = mine;
    }
    try {
      return await loading;
    } catch (error) {
      if (cached) return cached.flags;
      throw error;
    }
  };

  return {
    all,
    get: async (key) => (await all())[key],
    assertOn: async (key) => {
      if (!(await all())[key]) throw apiError("feature_off", { details: { flag: key } });
    },
    set: async (key, enabled, staffId) => {
      await write(db, key, enabled, staffId, clock());
      invalidate();
    },
    write,
    invalidate,
  };
}
