import type { TwilioVerifyConfig } from "../env";
import { OtpSendError, type OtpChannel, type OtpCheckResult, type OtpProvider, type OtpStartResult } from "./types";

/**
 * Twilio Verify (29-Dec): the service that makes, sends and checks the six digits. One Verify
 * service (`VA…`, `TWILIO_VERIFY_SERVICE_SID`), created once in Twilio's console; this code never
 * creates one. Signed in with an API key (`SK…` + secret), never the account's auth token.
 *
 *   POST /v2/Services/{VA}/Verifications       To, Channel (sms | whatsapp | email), Locale
 *   POST /v2/Services/{VA}/VerificationCheck   To, Code  →  200 { status: approved | pending } | 404 (20404: none open)
 *
 * A code to a mobile goes by the channel of `LOGIN_CODE_CHANNEL`; a code to an email (29-Dec) by
 * `email`, which the Verify service must have configured (Twilio console → Verify → the service →
 * Email integration, with a SendGrid API key and a template that prints `{{twilio_code}}`); without
 * it Twilio refuses the send and the app says `otp_failed`.
 *
 * No `RiskCheck` parameter and nothing that turns Twilio's own guards off. No retry: a retried
 * send is a second text and a second charge. Errors carry Twilio's numeric code and the HTTP
 * status only: the text of Twilio's answer quotes the number and never reaches a log.
 */

export const TWILIO_VERIFY_BASE = "https://verify.twilio.com/v2";
const TIMEOUT_MS = 10_000;

type Answer = { ok: boolean; status: number; data: Record<string, unknown> };

export function createTwilioVerifyProvider(
  config: TwilioVerifyConfig,
  channel: Exclude<OtpChannel, "log" | "email">,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): OtpProvider {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const base = `${TWILIO_VERIFY_BASE}/Services/${encodeURIComponent(config.serviceSid)}`;
  const authorization = `Basic ${Buffer.from(`${config.keySid}:${config.keySecret}`, "utf8").toString("base64")}`;

  async function post(path: string, params: Record<string, string>): Promise<Answer> {
    let response: Response;
    try {
      response = await fetchImpl(`${base}/${path}`, {
        method: "POST",
        headers: { authorization, accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // a timeout or a refused connection: nothing to read, nothing of the keys to leak
      throw new OtpSendError("failed", null, null);
    }
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch {
      // not JSON: the status says enough
    }
    return { ok: response.ok, status: response.status, data };
  }

  function errorCode(answer: Answer): number | null {
    return typeof answer.data.code === "number" && Number.isInteger(answer.data.code) ? answer.data.code : null;
  }

  return {
    channel,
    async start({ to, kind, locale }) {
      const via: OtpChannel = kind === "email" ? "email" : channel;
      const answer = await post("Verifications", { To: to, Channel: via, Locale: locale });
      const code = errorCode(answer);
      if (!answer.ok) {
        if (code === 60200) throw new OtpSendError("invalid_number", code, answer.status);
        if (code === 60203 || code === 60202 || answer.status === 429) throw new OtpSendError("too_many", code, answer.status);
        if (code === 60605 || code === 60410) throw new OtpSendError("blocked", code, answer.status);
        throw new OtpSendError("failed", code, answer.status);
      }
      const sid = typeof answer.data.sid === "string" && /^VE[0-9a-f]{32}$/.test(answer.data.sid) ? answer.data.sid : null;
      const status = typeof answer.data.status === "string" ? answer.data.status : "";
      if (status !== "pending") throw new OtpSendError("failed", code, answer.status);
      return { sid, channel: via } satisfies OtpStartResult;
    },
    async check({ to, code }) {
      const answer = await post("VerificationCheck", { To: to, Code: code });
      const twilioCode = errorCode(answer);
      if (answer.ok) {
        const status = typeof answer.data.status === "string" ? answer.data.status : "";
        // only the word `approved` opens anything; `pending` is a wrong code; anything else is nothing
        if (status === "approved") return "approved";
        if (status === "pending") return "wrong";
        throw new OtpSendError("failed", twilioCode, answer.status);
      }
      if (answer.status === 404 || twilioCode === 20404) return "expired";
      if (twilioCode === 60202 || answer.status === 429) return "too_many";
      throw new OtpSendError("failed", twilioCode, answer.status);
    },
  } satisfies OtpProvider as OtpProvider & { check: (input: { to: string; code: string }) => Promise<OtpCheckResult> };
}
