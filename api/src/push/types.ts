import type { PushData } from "@/src/contract/api";

/**
 * The seam between the API and a push service (schema 15). A provider is one file beside this one
 * (`expo.ts`, `log.ts`) and one branch in `index.ts`.
 *
 * Rules every provider keeps:
 *   - It never touches the database: it sends and answers one ticket per message, in order.
 *   - It never logs or throws a token, a title or a body (an error says a status, nothing more).
 *   - One call sends at most `PUSH_BATCH` messages (Expo's own limit per request).
 *   - A transport failure (no answer, a 5xx, an answer it cannot read) throws; the service
 *     tries once more and then gives up. A per-message refusal is a ticket, not a throw.
 */

export const PUSH_BATCH = 100;

export type PushMessage = {
  /** The Expo push token. */
  to: string;
  title: string;
  body: string;
  /** Where the app goes when the notification is tapped. Never personal data. */
  data: PushData;
};

/** `error` is the provider's code (`DeviceNotRegistered`, `MessageTooBig`…), or null when it gave none. */
export type PushTicket = { ok: true } | { ok: false; error: string | null };

export type PushProvider = {
  readonly name: string;
  send: (messages: readonly PushMessage[]) => Promise<PushTicket[]>;
};

/** The provider's code for a token whose app was uninstalled or whose permission was withdrawn. */
export const DEVICE_NOT_REGISTERED = "DeviceNotRegistered";
