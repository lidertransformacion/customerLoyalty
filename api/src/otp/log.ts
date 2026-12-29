import { LOGIN_CODE_ATTEMPTS, LOGIN_CODE_LENGTH, LOGIN_CODE_MINUTES } from "@/src/data/rules";

import { randomDigits } from "../lib/codes";
import type { OtpProvider } from "./types";

/**
 * `LOGIN_CODE_PROVIDER=log` (development only; refused in production by `env.ts`): the code is
 * made here, written to the server's console and kept in memory for ten minutes, five tries, one
 * open code per number. It behaves like Verify so the screens can be tried without an SMS.
 */
export function createLogOtpProvider(log: { info: (object: object, message: string) => void }, now: () => Date = () => new Date()): OtpProvider {
  const open = new Map<string, { code: string; expiresAt: number; attempts: number }>();
  return {
    channel: "log",
    async start({ to, kind }) {
      const code = randomDigits(LOGIN_CODE_LENGTH);
      open.set(to, { code, expiresAt: now().getTime() + LOGIN_CODE_MINUTES * 60_000, attempts: 0 });
      // `digits`, not `code`: the logger blanks every key called `code`, and this line exists to be read
      const masked = kind === "email" ? `${to[0]}•••${to.slice(to.lastIndexOf("@"))}` : `•••• ${to.slice(-4)}`;
      log.info({ loginCode: { to: masked, kind, digits: code, minutes: LOGIN_CODE_MINUTES } }, "login code (development sender)");
      return { sid: null, channel: "log" };
    },
    async check({ to, code }) {
      const entry = open.get(to);
      if (!entry || entry.expiresAt <= now().getTime()) {
        open.delete(to);
        return "expired";
      }
      if (entry.attempts >= LOGIN_CODE_ATTEMPTS) return "too_many";
      entry.attempts += 1;
      if (entry.code !== code.replace(/\s+/g, "")) return "wrong";
      open.delete(to);
      return "approved";
    },
  };
}
