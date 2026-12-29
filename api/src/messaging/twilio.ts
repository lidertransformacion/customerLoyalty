/**
 * Twilio Programmable Messaging: one text to one phone, by SMS or WhatsApp. The house's own
 * outbound channel (28-Dec, Santiago) for notices and promotions when they come. Sign-in codes do
 * NOT go through here since 29-Dec: Twilio Verify sends and checks them (`src/otp/twilio-verify.ts`),
 * so nothing reads this client yet and none of its keys are in `.env.example` for now.
 *
 * The keys (`TWILIO_*`) live in `api/.env` in development and in the Worker's secrets or Secrets
 * Manager elsewhere (`env.ts` reads and checks them). Nothing of them reaches the browser, a log
 * line or an error: an error names Twilio's numeric code and the HTTP status, never the answer's
 * text, which quotes the number it could not reach.
 *
 * Senders. SMS goes through a Messaging Service (`MG…`, a pool of numbers: Twilio picks one,
 * spreads the load and keeps the opt-outs) or one number (`TWILIO_SMS_FROM`). WhatsApp goes from
 * the WhatsApp sender (`TWILIO_WHATSAPP_FROM`), with a Content Template (`HX…`, approved by Meta,
 * the code as its variable «1») or a plain body (the sandbox, or inside an open conversation).
 *
 * One request, one retry on a transport failure or a 5xx/429; a 4xx is final (a bad number, an
 * unverified sender) and the caller logs it. Never called inside a transaction.
 */

export type TwilioAuth = { kind: "token"; authToken: string } | { kind: "apiKey"; keySid: string; keySecret: string };

export type TwilioConfig = {
  accountSid: string;
  auth: TwilioAuth;
  /** How SMS leaves: a Messaging Service or one number; null when SMS is not configured. */
  sms: { messagingServiceSid: string } | { from: string } | null;
  /** The WhatsApp sender (E.164, without the `whatsapp:` prefix) and its optional template; null when not configured. */
  whatsapp: { from: string; contentSid: string | null } | null;
};

export type TextChannel = "sms" | "whatsapp";

export type OutboundText = {
  channel: TextChannel;
  /** E.164 (`+573001234567`), as `normaliseContact` gives it. */
  to: string;
  /** The text. With a WhatsApp template it is the fallback body; the template's variables go in `variables`. */
  body: string;
  /** WhatsApp template variables, by their number («1», «2»…). Ignored on SMS and without a template. */
  variables?: Record<string, string>;
};

export type TextReceipt = {
  /** Twilio's message sid (`SM…` / `MM…`): safe to log, says nothing about the person. */
  messageSid: string;
  /** Twilio's status at acceptance: `queued`, `accepted`, `sending`… */
  status: string;
};

export type TwilioClient = {
  /** Which channels this configuration can send on. */
  readonly channels: ReadonlySet<TextChannel>;
  send: (text: OutboundText) => Promise<TextReceipt>;
};

export const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";
const TIMEOUT_MS = 10_000;
const RETRY_AFTER_MS = 500;

/** An error the caller may log whole: a status, a Twilio code, nothing quoted from the answer. */
export class TwilioError extends Error {
  constructor(
    readonly httpStatus: number | null,
    readonly twilioCode: number | null,
    readonly retryable: boolean,
  ) {
    super(httpStatus === null ? "twilio: no answer" : `twilio: HTTP ${httpStatus}${twilioCode === null ? "" : ` (error ${twilioCode})`}`);
    this.name = "TwilioError";
  }
}

export function createTwilioClient(
  config: TwilioConfig,
  options: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {},
): TwilioClient {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const url = `${TWILIO_API_BASE}/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`;
  const credentials = config.auth.kind === "token" ? `${config.accountSid}:${config.auth.authToken}` : `${config.auth.keySid}:${config.auth.keySecret}`;
  const authorization = `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;

  const channels = new Set<TextChannel>();
  if (config.sms) channels.add("sms");
  if (config.whatsapp) channels.add("whatsapp");

  function form(text: OutboundText): URLSearchParams {
    const params = new URLSearchParams();
    if (text.channel === "sms") {
      if (!config.sms) throw new Error("twilio: SMS is not configured (TWILIO_MESSAGING_SERVICE_SID or TWILIO_SMS_FROM)");
      params.set("To", text.to);
      if ("messagingServiceSid" in config.sms) params.set("MessagingServiceSid", config.sms.messagingServiceSid);
      else params.set("From", config.sms.from);
      params.set("Body", text.body);
      return params;
    }
    if (!config.whatsapp) throw new Error("twilio: WhatsApp is not configured (TWILIO_WHATSAPP_FROM)");
    params.set("To", `whatsapp:${text.to}`);
    params.set("From", `whatsapp:${config.whatsapp.from}`);
    if (config.whatsapp.contentSid) {
      params.set("ContentSid", config.whatsapp.contentSid);
      params.set("ContentVariables", JSON.stringify(text.variables ?? {}));
    } else {
      params.set("Body", text.body);
    }
    return params;
  }

  async function once(body: URLSearchParams): Promise<TextReceipt> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization, accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // a timeout or a refused connection: nothing of the answer to read, nothing of the keys to leak
      throw new TwilioError(null, null, true);
    }
    let answer: Record<string, unknown> = {};
    try {
      answer = (await response.json()) as Record<string, unknown>;
    } catch {
      // not JSON: the status says enough
    }
    const code = typeof answer.code === "number" && Number.isInteger(answer.code) ? answer.code : null;
    if (!response.ok) throw new TwilioError(response.status, code, response.status === 429 || response.status >= 500);
    const sid = typeof answer.sid === "string" && /^[A-Z]{2}[0-9a-f]{32}$/.test(answer.sid) ? answer.sid : null;
    const status = typeof answer.status === "string" && /^[a-z_]{1,32}$/.test(answer.status) ? answer.status : "unknown";
    if (!sid) throw new TwilioError(response.status, code, false);
    if (status === "failed" || status === "undelivered") {
      const errorCode = typeof answer.error_code === "number" ? answer.error_code : code;
      throw new TwilioError(response.status, errorCode, false);
    }
    return { messageSid: sid, status };
  }

  return {
    channels,
    async send(text) {
      const body = form(text);
      try {
        return await once(body);
      } catch (error) {
        if (!(error instanceof TwilioError) || !error.retryable) throw error;
        await sleep(RETRY_AFTER_MS);
        return once(body);
      }
    },
  };
}
