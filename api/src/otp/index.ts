import type { Env } from "../env";
import { createLogOtpProvider } from "./log";
import { createTwilioVerifyProvider } from "./twilio-verify";
import { createTurnstileVerifier, type TurnstileVerifier } from "./turnstile";
import type { OtpProvider } from "./types";

export type { OtpChannel, OtpCheckResult, OtpProvider, OtpSendFailure, OtpStartResult } from "./types";
export { OtpSendError } from "./types";
export type { TurnstileVerifier } from "./turnstile";

/**
 * The door by phone (29-Dec): one sender of codes per process, chosen by `LOGIN_CODE_PROVIDER`
 * (`env.ts`): empty (none: `POST /auth/code` answers `503 login_code_unavailable` and nobody gets
 * in), `log` (development: the code goes to the console) or `twilio` (Twilio Verify). The code is
 * a credential: it travels to the member's phone and nowhere else.
 */
export function createOtpProvider(env: Env, log: { info: (object: object, message: string) => void }, now?: () => Date): OtpProvider | null {
  if (!env.loginCodes) return null;
  if (env.loginCodes.provider === "twilio") return createTwilioVerifyProvider(env.loginCodes.verify, env.loginCodes.channel);
  return createLogOtpProvider(log, now);
}

/** The human check before a code (`TURNSTILE_*`), or null when the keys are not set. */
export function createTurnstile(env: Env): TurnstileVerifier | null {
  return env.otp.turnstile ? createTurnstileVerifier(env.otp.turnstile.secretKey) : null;
}
