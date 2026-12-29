import type { ContactKind, LoginCodeChannel } from "@/src/contract/api";

/**
 * The sender of sign-in codes (29-Dec). The code is made, sent and checked by the sender: the
 * server never sees it, never stores it, never logs it. One sender per process, chosen by
 * `LOGIN_CODE_PROVIDER` (`index.ts`): Twilio Verify, or the development one that prints the code.
 */

export type OtpChannel = LoginCodeChannel;

export type OtpStartResult = {
  /** The sender's id of this verification (Twilio: `VE…`), safe to log and to store. */
  sid: string | null;
  channel: OtpChannel;
};

/**
 * What the sender said about a code:
 * - `approved`: the code is the one sent to that number, and it was open. The only outcome that opens anything.
 * - `wrong`: not the code (Twilio answers HTTP 200 with status `pending`).
 * - `expired`: no open verification for that number: the code expired or was already used (Twilio: 404 / 20404).
 * - `too_many`: the sender stopped taking guesses for this number for a while (Twilio 60202).
 */
export type OtpCheckResult = "approved" | "wrong" | "expired" | "too_many";

/**
 * Why a code could not be sent. The caller maps each to an answer of the contract:
 * - `invalid_number`: the sender refuses the address itself, number or email (Twilio 60200).
 * - `too_many`: the sender's own limit on this number (Twilio 60203): wait a few minutes.
 * - `blocked`: a country the sender does not deliver to, or its fraud guard (Twilio 60605 / 60410).
 * - `failed`: anything else: no answer, a 5xx, an unknown code. Logged with the numeric code, never retried here.
 */
export type OtpSendFailure = "invalid_number" | "too_many" | "blocked" | "failed";

export class OtpSendError extends Error {
  constructor(
    readonly reason: OtpSendFailure,
    /** The sender's numeric error code, for the log and the `otp_requests` row; never its text (Twilio's quotes the number). */
    readonly senderCode: number | null,
    readonly httpStatus: number | null,
  ) {
    super(`otp: ${reason}${senderCode === null ? "" : ` (sender error ${senderCode})`}${httpStatus === null ? "" : ` HTTP ${httpStatus}`}`);
    this.name = "OtpSendError";
  }
}

export type OtpProvider = {
  /** How a code to a mobile travels (`LOGIN_CODE_CHANNEL`). A code to an email (29-Dec) always travels by `email`, or `log` in development. */
  readonly channel: OtpChannel;
  /** Sends a code to `to`: a mobile in E.164 or (29-Dec) an email in lower case, as `kind` says. Throws `OtpSendError`. Never retries on its own: a second text costs twice. */
  start: (input: { to: string; kind: ContactKind; locale: "es" | "en" }) => Promise<OtpStartResult>;
  /** Checks a code for `to`. A failure of the sender itself (no answer, 5xx) throws `OtpSendError("failed")`; nothing is approved. */
  check: (input: { to: string; code: string }) => Promise<OtpCheckResult>;
};
