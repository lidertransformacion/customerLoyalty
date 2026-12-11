import { copy } from "@/src/i18n/strings";

import type { Db } from "../db/client";
import type { Env } from "../env";
import type { FlagStore } from "../lib/flags";
import type { Clock } from "../lib/time";
import { createExpoProvider } from "./expo";
import { createLogProvider } from "./log";
import { DEVICE_NOT_REGISTERED, PUSH_BATCH, type PushMessage, type PushProvider, type PushTicket } from "./types";

export * from "./types";
export { createExpoProvider, EXPO_PROVIDER, EXPO_PUSH_URL } from "./expo";
export { createLogProvider, LOG_PROVIDER } from "./log";

/**
 * Push notifications to the native app (schema 15, `migrations/0015_push_devices.sql`).
 *
 * The provider this process runs, from `PUSH_PROVIDER` (validated in `env.ts`):
 *   ""     none: nothing is sent (devices still register while the flag is on)
 *   log    development only (refused in production): a log line, nothing sent
 *   expo   the Expo Push API, with the optional `EXPO_ACCESS_TOKEN`
 *
 * AFTER THE COMMIT. A handler collects what it will announce in a list while its transaction runs
 * and hands the list to `notify` once the transaction has returned. A rollback leaves the list
 * unsent; nothing in the transaction waits on a network; `notify` never throws and never makes the
 * request wait, and a failed send never fails the business request. A transport failure is tried
 * once more; then the push is dropped (a log line with counts). A crash between the commit and the
 * send loses that push: a notification is a courtesy, the app shows the truth when it is opened.
 *
 * What a push carries: a title, a body (the copy of `copy.push`, the store's name, an order code,
 * a number of cerezas) and `data.path`. Never a cédula, a name, a note or a comment.
 */

export function createPushProvider(env: Env, log: { info: (object: object, message: string) => void }): PushProvider | null {
  const config = env.push;
  if (config === null) return null;
  switch (config.provider) {
    case "log":
      return createLogProvider(log);
    case "expo":
      return createExpoProvider(config.expo);
  }
}

/** Something that happened to a member, committed, worth a push. */
export type PushNotice =
  /** An order of theirs (any mode) was handed over at the comandas board (`orders.deliver`). */
  | { kind: "order_ready"; memberId: string; orderId: string; orderCode: string; storeId: string }
  /** A purchase registered at the counter credited cerezas (`counter.registerPurchase`). */
  | { kind: "cerezas_earned"; memberId: string; cerezas: number; storeId: string };

export type PushService = {
  /** The provider's name, or null when none is configured. */
  readonly provider: string | null;
  /** Sends these notices in the background. Call it only after the transaction committed. Never throws. */
  notify: (notices: readonly PushNotice[]) => void;
  /** Waits for the sends in flight. Tests, and shutdown. */
  idle: () => Promise<void>;
};

export type PushLog = { info: (object: object, message: string) => void; warn: (object: object, message: string) => void };

export type PushServiceDeps = {
  db: Db;
  flags: FlagStore;
  provider: PushProvider | null;
  clock: Clock;
  log: PushLog;
  /** FOR TESTS: the pause before the one retry. */
  sleep?: (ms: number) => Promise<void>;
};

const RETRY_AFTER_MS = 1_000;

/** Title, body and path of a notice. Pure: the words live in `src/i18n/strings.ts`. */
export function pushContent(notice: PushNotice, storeName: string): Omit<PushMessage, "to"> {
  switch (notice.kind) {
    case "order_ready":
      return {
        title: copy.push.orderReadyTitle,
        body: copy.push.orderReadyBody(notice.orderCode, storeName),
        data: { path: `/table?pedido=${encodeURIComponent(notice.orderId)}` },
      };
    case "cerezas_earned":
      return { title: copy.push.cerezasTitle, body: copy.push.cerezasBody(notice.cerezas, storeName), data: { path: "/home/historial" } };
  }
}

export function createPushService(deps: PushServiceDeps): PushService {
  const { db, flags, provider, clock, log } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const inFlight = new Set<Promise<void>>();

  const sendOnce = async (batch: readonly PushMessage[]): Promise<PushTicket[] | null> => {
    if (!provider) return null;
    try {
      return await provider.send(batch);
    } catch {
      await sleep(RETRY_AFTER_MS);
      try {
        return await provider.send(batch);
      } catch {
        return null;
      }
    }
  };

  const deliver = async (notice: PushNotice): Promise<void> => {
    if (!provider) return;
    if (!(await flags.get("push_notifications"))) return;
    const devices = await db.selectFrom("push_devices").select("token").where("member_id", "=", notice.memberId).where("revoked_at", "is", null).execute();
    if (devices.length === 0) return;
    const store = await db.selectFrom("stores").select("name").where("id", "=", notice.storeId).executeTakeFirst();
    const content = pushContent(notice, store?.name ?? copy.brand);
    const messages = devices.map((device): PushMessage => ({ to: device.token, ...content }));

    let sent = 0;
    let gone = 0;
    let failed = 0;
    for (let start = 0; start < messages.length; start += PUSH_BATCH) {
      const batch = messages.slice(start, start + PUSH_BATCH);
      const tickets = await sendOnce(batch);
      if (!tickets) {
        failed += batch.length;
        continue;
      }
      for (const [index, ticket] of tickets.entries()) {
        const message = batch[index];
        if (ticket.ok) sent += 1;
        else if (ticket.error === DEVICE_NOT_REGISTERED && message) {
          gone += 1;
          await db
            .updateTable("push_devices")
            .set({ revoked_at: clock(), revoked_reason: "device_not_registered" })
            .where("token", "=", message.to)
            .where("member_id", "=", notice.memberId)
            .where("revoked_at", "is", null)
            .execute();
        } else failed += 1;
      }
    }
    const counts = { kind: notice.kind, devices: messages.length, sent, gone, failed };
    if (failed > 0) log.warn(counts, "push: some sends failed");
    else log.info(counts, "push sent");
  };

  return {
    provider: provider?.name ?? null,
    notify(notices) {
      if (!provider) return;
      for (const notice of notices) {
        const job: Promise<void> = deliver(notice)
          .catch((error: unknown) => log.warn({ kind: notice.kind, err: error instanceof Error ? error.name : "unknown" }, "push: could not send"))
          .finally(() => inFlight.delete(job));
        inFlight.add(job);
      }
    },
    async idle() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
  };
}
