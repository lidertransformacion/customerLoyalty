import { sql } from "kysely";

import type { Db } from "../db/client";
import type { WalletPassRow } from "../db/types";
import type { ApnsSender } from "./apns";
import type { GoogleWalletClient } from "./google";

/**
 * The update worker: sends what changed, after it was committed.
 *
 * Triggers of migration 0010 raise `wallet_passes.change_seq` inside the transaction that moved
 * the cerezas, a stamp, the card, the name or the status (or `revokeCardCode` does). Nothing in
 * that transaction touches a network. Every few seconds this worker takes the cards whose
 * `change_seq` is ahead of `synced_seq` and, for each:
 *
 *   1. stamps `updated_at` with the clock (what Apple's «serials changed since» compares),
 *   2. Apple: pushes every device registered for the pass (a dead token is unregistered),
 *   3. Google: PATCHes the loyalty object with what the card shows now,
 *   4. moves `synced_seq` to the change it saw. A change made meanwhile stays ahead and is sent on
 *      the next tick. A send that failed is tried again on the next ticks, `MAX_ATTEMPTS` times.
 *
 * Two tasks of the service may both send the same update: harmless (a push only says «ask me»,
 * and a PATCH is idempotent). Logs carry counts only, never a member, a serial or a token.
 */

export const MAX_ATTEMPTS = 5;
const BATCH = 50;

export type PassUpdaterLog = { info: (object: object, message: string) => void; warn: (object: object, message: string) => void };

export type PassUpdaterDeps = {
  db: Db;
  /** Null when Apple Wallet is not configured. */
  apns: ApnsSender | null;
  /** Null when Google Wallet is not configured. `patch` builds the body from the card as it is now. */
  google: { client: GoogleWalletClient; patch: (pass: WalletPassRow) => Promise<{ objectId: string; body: Record<string, unknown> }> } | null;
  log: PassUpdaterLog;
};

export type TickResult = { passes: number; pushes: number; gone: number; patches: number; failed: number };

export type PassUpdater = {
  /** One round. Tests call it directly. */
  tick: () => Promise<TickResult>;
  start: (intervalMs?: number) => void;
  stop: () => Promise<void>;
};

export function createPassUpdater(deps: PassUpdaterDeps): PassUpdater {
  const { db, apns, google, log } = deps;
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<TickResult> | null = null;

  const unregister = async (deviceId: string, serial: string) => {
    await db.deleteFrom("apple_pass_registrations").where("device_id", "=", deviceId).where("serial", "=", serial).execute();
    await db
      .deleteFrom("apple_pass_devices")
      .where("device_id", "=", deviceId)
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom("apple_pass_registrations").select("serial").where("apple_pass_registrations.device_id", "=", deviceId))))
      .execute();
  };

  const tick = async (): Promise<TickResult> => {
    const result: TickResult = { passes: 0, pushes: 0, gone: 0, patches: 0, failed: 0 };
    const rows = await db
      .selectFrom("wallet_passes")
      .selectAll()
      .whereRef("change_seq", ">", "synced_seq")
      .orderBy("updated_at")
      .limit(BATCH)
      .execute();

    for (const row of rows) {
      result.passes += 1;
      let retry = false;
      await sql`UPDATE wallet_passes SET updated_at = clock_timestamp() WHERE member_id = ${row.member_id}`.execute(db);

      if (apns && row.apple_issued_at) {
        const devices = await db
          .selectFrom("apple_pass_registrations")
          .innerJoin("apple_pass_devices", "apple_pass_devices.device_id", "apple_pass_registrations.device_id")
          .select(["apple_pass_devices.device_id", "apple_pass_devices.push_token"])
          .where("apple_pass_registrations.serial", "=", row.serial)
          .execute();
        for (const device of devices) {
          const outcome = await apns.push(device.push_token);
          if (outcome === "sent") result.pushes += 1;
          else if (outcome === "gone") {
            result.gone += 1;
            await unregister(device.device_id, row.serial);
          } else {
            result.failed += 1;
            retry = true;
          }
        }
      }

      if (google && row.google_issued_at) {
        try {
          const { objectId, body } = await google.patch(row);
          const outcome = await google.client.patchObject(objectId, body);
          if (outcome === "updated") result.patches += 1;
          else if (outcome === "failed") {
            result.failed += 1;
            retry = true;
          }
        } catch {
          result.failed += 1;
          retry = true;
        }
      }

      if (retry && row.sync_attempts + 1 < MAX_ATTEMPTS) {
        await sql`UPDATE wallet_passes SET sync_attempts = sync_attempts + 1 WHERE member_id = ${row.member_id}`.execute(db);
      } else {
        await sql`
          UPDATE wallet_passes SET synced_seq = GREATEST(synced_seq, ${row.change_seq}::bigint), sync_attempts = 0
          WHERE member_id = ${row.member_id}
        `.execute(db);
      }
    }
    if (result.failed > 0) log.warn({ ...result }, "wallet pass updates: some sends failed");
    else if (result.passes > 0) log.info({ ...result }, "wallet pass updates sent");
    return result;
  };

  const guarded = (): Promise<TickResult> => {
    if (!running) {
      running = tick().finally(() => {
        running = null;
      });
    }
    return running;
  };

  return {
    tick: guarded,
    start(intervalMs = 15_000) {
      if (timer || (!apns && !google)) return;
      timer = setInterval(() => {
        guarded().catch((error: unknown) => log.warn({ err: error }, "wallet pass update round failed"));
      }, intervalMs);
      timer.unref();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await running?.catch(() => undefined);
      await apns?.close();
    },
  };
}
