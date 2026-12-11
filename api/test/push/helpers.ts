import type { PushMessage, PushProvider, PushTicket } from "../../src/push";
import type { TestApp } from "../helpers/app";

/** Helpers only the push tests use. */

/** A token of the Expo shape, unique per call. */
export function expoToken(): string {
  return `ExponentPushToken[${crypto.randomUUID().replace(/-/g, "").slice(0, 22)}]`;
}

export type FakePush = PushProvider & {
  /** Every batch handed to `send`, in order (a retried batch appears twice). */
  batches: PushMessage[][];
  /** Every message of every batch that was answered. */
  sent: PushMessage[];
  /** What a ticket says for a token; default ok. */
  ticketFor: (token: string) => PushTicket;
  /** Throw on the next N calls (a transport failure). */
  failNext: number;
  /** Called inside `send`, before answering: to look at the database while the push goes out. */
  onSend: ((batch: readonly PushMessage[]) => Promise<void>) | null;
  reset: () => void;
};

export function fakePush(): FakePush {
  const fake: FakePush = {
    name: "fake",
    batches: [],
    sent: [],
    ticketFor: () => ({ ok: true }),
    failNext: 0,
    onSend: null,
    async send(messages) {
      fake.batches.push([...messages]);
      if (fake.onSend) await fake.onSend(messages);
      if (fake.failNext > 0) {
        fake.failNext -= 1;
        throw new Error("network down");
      }
      fake.sent.push(...messages);
      return messages.map((message) => fake.ticketFor(message.to));
    },
    reset() {
      fake.batches = [];
      fake.sent = [];
      fake.ticketFor = () => ({ ok: true });
      fake.failNext = 0;
      fake.onSend = null;
    },
  };
  return fake;
}

export async function deviceRow(t: TestApp, token: string) {
  return t.db.selectFrom("push_devices").selectAll().where("token", "=", token).executeTakeFirst();
}
