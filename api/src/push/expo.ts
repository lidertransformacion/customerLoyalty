import { PUSH_BATCH, type PushMessage, type PushProvider, type PushTicket } from "./types";

/**
 * The Expo Push API (`PUSH_PROVIDER=expo`): one POST of up to 100 messages, one ticket back per
 * message, in order. `EXPO_ACCESS_TOKEN` is sent only when set (Expo's «enhanced push security»)
 * and is never logged nor put in an error.
 *
 * Only tickets are read. Expo's later receipts (`getReceipts`) can also say `DeviceNotRegistered`;
 * a token that dies that way is caught by the ticket of the next push to it.
 */

export const EXPO_PROVIDER = "expo";
export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const TIMEOUT_MS = 10_000;

type ExpoTicket = { status?: unknown; details?: { error?: unknown } | null };

export function createExpoProvider(config: { accessToken: string | null }, fetchImpl: typeof fetch = fetch): PushProvider {
  return {
    name: EXPO_PROVIDER,
    async send(messages: readonly PushMessage[]): Promise<PushTicket[]> {
      if (messages.length === 0) return [];
      if (messages.length > PUSH_BATCH) throw new Error(`expo push: at most ${PUSH_BATCH} messages per request`);
      const response = await fetchImpl(EXPO_PUSH_URL, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(config.accessToken ? { authorization: `Bearer ${config.accessToken}` } : {}),
        },
        body: JSON.stringify(
          messages.map((message) => ({ to: message.to, title: message.title, body: message.body, data: message.data, sound: "default", priority: "high" })),
        ),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`expo push: HTTP ${response.status}`);
      let answer: { data?: unknown };
      try {
        answer = (await response.json()) as { data?: unknown };
      } catch {
        throw new Error("expo push: the answer is not JSON");
      }
      if (!Array.isArray(answer.data) || answer.data.length !== messages.length) throw new Error("expo push: the answer has no ticket per message");
      return (answer.data as ExpoTicket[]).map((ticket): PushTicket => {
        if (ticket?.status === "ok") return { ok: true };
        const code = ticket?.details?.error;
        return { ok: false, error: typeof code === "string" && /^[A-Za-z]{1,64}$/.test(code) ? code : null };
      });
    },
  };
}
