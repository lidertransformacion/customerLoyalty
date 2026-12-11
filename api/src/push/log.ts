import type { PushMessage, PushProvider, PushTicket } from "./types";

/**
 * `PUSH_PROVIDER=log`: development only (refused in production by `env.ts`). Sends nothing; writes
 * one log line per batch with the count and the paths, never a token, a title or a body.
 */

export const LOG_PROVIDER = "log";

export function createLogProvider(log: { info: (object: object, message: string) => void }): PushProvider {
  return {
    name: LOG_PROVIDER,
    async send(messages: readonly PushMessage[]): Promise<PushTicket[]> {
      log.info({ messages: messages.length, paths: [...new Set(messages.map((message) => message.data.path))] }, "push (log provider): not sent");
      return messages.map(() => ({ ok: true }));
    },
  };
}
