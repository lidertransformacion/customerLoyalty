import { describe, expect, it } from "vitest";

import { OtpSendError } from "../../src/otp";
import { createTwilioVerifyProvider, TWILIO_VERIFY_BASE } from "../../src/otp/twilio-verify";

/**
 * Twilio Verify, talked to through a fake `fetch`: what the adapter sends, and what it makes of
 * each answer. No request leaves these tests.
 */

const CONFIG = { serviceSid: `VA${"a".repeat(32)}`, keySid: `SK${"b".repeat(32)}`, keySecret: "very-secret-key-value-123" };
const SID = `VE${"c".repeat(32)}`;

type Call = { url: string; init: RequestInit };

/** A fetch that answers from a script, one answer per call, and records what it was asked. */
function fakeFetch(answers: ({ status: number; body?: unknown } | "throw")[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = answers.shift();
    if (next === undefined) throw new Error("the fake fetch ran out of answers");
    if (next === "throw") throw new TypeError("fetch failed");
    return new Response(next.body === undefined ? "" : JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function provider(answers: ({ status: number; body?: unknown } | "throw")[], channel: "sms" | "whatsapp" = "sms") {
  const { fetchImpl, calls } = fakeFetch(answers);
  return { otp: createTwilioVerifyProvider(CONFIG, channel, { fetch: fetchImpl, timeoutMs: 1000 }), calls };
}

describe("start", () => {
  it("POSTs the number, the channel and the language, form-encoded, signed with the API key; a pending answer is a sent code", async () => {
    const { otp, calls } = provider([{ status: 201, body: { sid: SID, status: "pending" } }]);
    const result = await otp.start({ to: "+573001234567", kind: "phone", locale: "es" });
    expect(result).toEqual({ sid: SID, channel: "sms" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${TWILIO_VERIFY_BASE}/Services/${CONFIG.serviceSid}/Verifications`);
    expect(calls[0]?.init.method).toBe("POST");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(headers.authorization).toBe(`Basic ${Buffer.from(`${CONFIG.keySid}:${CONFIG.keySecret}`).toString("base64")}`);
    expect(String(calls[0]?.init.body)).toBe("To=%2B573001234567&Channel=sms&Locale=es");
    // nothing that turns Twilio's own guards off
    expect(String(calls[0]?.init.body)).not.toMatch(/RiskCheck/i);
  });

  it("sends by WhatsApp when the channel says so", async () => {
    const { otp, calls } = provider([{ status: 201, body: { sid: SID, status: "pending" } }], "whatsapp");
    expect(await otp.start({ to: "+573001234567", kind: "phone", locale: "en" })).toEqual({ sid: SID, channel: "whatsapp" });
    expect(String(calls[0]?.init.body)).toBe("To=%2B573001234567&Channel=whatsapp&Locale=en");
  });

  it("29-Dec: a code to an email travels by the email channel, whatever the mobile channel is", async () => {
    const { otp, calls } = provider([{ status: 201, body: { sid: SID, status: "pending" } }], "whatsapp");
    expect(await otp.start({ to: "laura@example.com", kind: "email", locale: "es" })).toEqual({ sid: SID, channel: "email" });
    expect(String(calls[0]?.init.body)).toBe("To=laura%40example.com&Channel=email&Locale=es");
  });

  it("maps Twilio's refusals by their numeric code, never by their text", async () => {
    const cases: [number, number, string][] = [
      [400, 60200, "invalid_number"],
      [429, 60203, "too_many"],
      [429, 60202, "too_many"],
      [403, 60605, "blocked"],
      [403, 60410, "blocked"],
      [400, 60212, "failed"],
      [500, 20500, "failed"],
    ];
    for (const [status, code, reason] of cases) {
      const { otp, calls } = provider([{ status, body: { code, message: `Something about +573001234567`, more_info: "https://www.twilio.com/docs/errors/" + code } }]);
      const error = await otp.start({ to: "+573001234567", kind: "phone", locale: "es" }).catch((caught: unknown) => caught);
      expect(error, String(code)).toBeInstanceOf(OtpSendError);
      expect(error, String(code)).toMatchObject({ reason, senderCode: code, httpStatus: status });
      expect(String((error as Error).message)).not.toContain("3001234567");
      // one request, no retry
      expect(calls).toHaveLength(1);
    }
  });

  it("an answer without a pending status, a non-JSON body or no answer at all is a failure, and never a sent code", async () => {
    const odd = provider([{ status: 201, body: { sid: SID, status: "canceled" } }]);
    await expect(odd.otp.start({ to: "+573001234567", kind: "phone", locale: "es" })).rejects.toMatchObject({ reason: "failed", httpStatus: 201 });
    const noJson = provider([{ status: 502 }]);
    await expect(noJson.otp.start({ to: "+573001234567", kind: "phone", locale: "es" })).rejects.toMatchObject({ reason: "failed", senderCode: null, httpStatus: 502 });
    const down = provider(["throw"]);
    await expect(down.otp.start({ to: "+573001234567", kind: "phone", locale: "es" })).rejects.toMatchObject({ reason: "failed", senderCode: null, httpStatus: null });
    expect(down.calls).toHaveLength(1);
  });

  it("a 429 without a code is still the sender's own limit", async () => {
    const { otp } = provider([{ status: 429, body: {} }]);
    await expect(otp.start({ to: "+573001234567", kind: "phone", locale: "es" })).rejects.toMatchObject({ reason: "too_many", senderCode: null, httpStatus: 429 });
  });

  it("keeps a sid only when it looks like one", async () => {
    const { otp } = provider([{ status: 201, body: { sid: "nope", status: "pending" } }]);
    expect(await otp.start({ to: "+573001234567", kind: "phone", locale: "es" })).toEqual({ sid: null, channel: "sms" });
  });
});

describe("check", () => {
  it("POSTs the number and the code; only `approved` approves, `pending` is a wrong code", async () => {
    const { otp, calls } = provider([
      { status: 200, body: { sid: SID, status: "approved", valid: true } },
      { status: 200, body: { sid: SID, status: "pending", valid: false } },
    ]);
    expect(await otp.check({ to: "+573001234567", code: "123456" })).toBe("approved");
    expect(await otp.check({ to: "+573001234567", code: "000000" })).toBe("wrong");
    expect(calls[0]?.url).toBe(`${TWILIO_VERIFY_BASE}/Services/${CONFIG.serviceSid}/VerificationCheck`);
    expect(String(calls[0]?.init.body)).toBe("To=%2B573001234567&Code=123456");
  });

  it("no open verification (404 / 20404) is expired; too many guesses (60202 / 429) is too_many", async () => {
    const { otp } = provider([
      { status: 404, body: { code: 20404, message: "The requested resource /Services/VA.../VerificationCheck was not found" } },
      { status: 429, body: { code: 60202, message: "Max check attempts reached" } },
      { status: 429, body: {} },
    ]);
    expect(await otp.check({ to: "+573001234567", code: "123456" })).toBe("expired");
    expect(await otp.check({ to: "+573001234567", code: "123456" })).toBe("too_many");
    expect(await otp.check({ to: "+573001234567", code: "123456" })).toBe("too_many");
  });

  it("anything else approves nothing: it throws, so the caller answers 503 and opens no session", async () => {
    const odd = provider([{ status: 200, body: { status: "canceled" } }]);
    await expect(odd.otp.check({ to: "+573001234567", code: "123456" })).rejects.toBeInstanceOf(OtpSendError);
    const valid = provider([{ status: 200, body: { valid: true } }]);
    // `valid: true` without the word `approved` is not an approval
    await expect(valid.otp.check({ to: "+573001234567", code: "123456" })).rejects.toBeInstanceOf(OtpSendError);
    const server = provider([{ status: 500, body: { code: 20500 } }]);
    await expect(server.otp.check({ to: "+573001234567", code: "123456" })).rejects.toMatchObject({ reason: "failed", senderCode: 20500 });
    const down = provider(["throw"]);
    await expect(down.otp.check({ to: "+573001234567", code: "123456" })).rejects.toMatchObject({ reason: "failed" });
  });

  it("the keys appear in the request and nowhere in an error", async () => {
    const { otp } = provider([{ status: 401, body: { code: 20003, message: "Authenticate" } }]);
    const error: unknown = await otp.start({ to: "+573001234567", kind: "phone", locale: "es" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OtpSendError);
    const text = JSON.stringify({ message: (error as Error).message, ...(error as object) });
    expect(text).not.toContain(CONFIG.keySecret);
    expect(text).not.toContain(CONFIG.keySid);
  });
});
