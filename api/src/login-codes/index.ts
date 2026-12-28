import type { LoginCodeChannel } from "@/src/contract/api";

import type { Env } from "../env";

/**
 * The sender of sign-in codes (21-Dec): the six digits a member types to sign in on another phone.
 *
 * One sender per process, chosen by `LOGIN_CODE_PROVIDER`: empty (none: `POST /auth/code` answers
 * `503 login_code_unavailable` and the app says the counter helps instead) or `log`, for
 * development only, which writes the code to the server's log and sends nothing. An SMS or
 * WhatsApp sender is added here, next to `log`, with its keys in `api/.env` or Secrets Manager;
 * nothing of it reaches the browser.
 *
 * The code is a credential. It travels to the member's phone and nowhere else: not to the audit
 * log, not to the answer of the API, and with `log` only to the development console.
 */

export type LoginCodeSender = {
  channel: LoginCodeChannel;
  /** Sends the code. Called AFTER the commit that stored its hash; a failure is logged and the member asks again. */
  send: (input: { to: string; code: string; expiresAt: Date }) => Promise<void>;
};

export function createLoginCodeSender(env: Env, log: { info: (object: object, message: string) => void }): LoginCodeSender | null {
  if (!env.loginCodes) return null;
  if (env.loginCodes.provider === "log") {
    return {
      channel: "log",
      // development: the code goes to the console, so the person running the API can type it
      send: async ({ to, code, expiresAt }) => {
        // `digits`, not `code`: the logger blanks every key called `code` (reset codes are called that), and this line exists to be read
        log.info({ loginCode: { to: `•••• ${to.slice(-4)}`, digits: code, expiresAt: expiresAt.toISOString() } }, "login code (development sender)");
      },
    };
  }
  return null;
}
