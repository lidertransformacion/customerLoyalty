import { describe, expect, it } from "vitest";

import { createTwilioClient, TWILIO_API_BASE, TwilioError, type TwilioConfig } from "./twilio";

/** The Twilio client against a stubbed `fetch`: no test reaches Twilio. */

const ACCOUNT = `AC${"a".repeat(32)}`;
const TOKEN = "b".repeat(32);
const SERVICE = `MG${"c".repeat(32)}`;
const TEMPLATE = `HX${"d".repeat(32)}`;
const SID = `SM${"e".repeat(32)}`;

const BASE: TwilioConfig = {
  accountSid: ACCOUNT,
  auth: { kind: "token", authToken: TOKEN },
  sms: { messagingServiceSid: SERVICE },
  whatsapp: { from: "+14155238886", contentSid: null },
};

type Call = { url: string; headers: Record<string, string>; form: URLSearchParams };

function stubFetch(answers: { status?: number; body?: unknown }[]) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, form: new URLSearchParams(String(init?.body)) });
    const answer = answers.shift() ?? { status: 201, body: { sid: SID, status: "queued" } };
    if (answer.body === "network") throw new TypeError("fetch failed");
    return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), { status: answer.status ?? 201, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, impl };
}

function client(config: TwilioConfig, answers: { status?: number; body?: unknown }[] = []) {
  const { calls, impl } = stubFetch(answers);
  const slept: number[] = [];
  const twilio = createTwilioClient(config, { fetch: impl, sleep: async (ms) => void slept.push(ms) });
  return { twilio, calls, slept };
}

describe("the Twilio client", () => {
  it("posts an SMS through the Messaging Service with basic auth, and reads the message sid", async () => {
    const { twilio, calls } = client(BASE);
    const receipt = await twilio.send({ channel: "sms", to: "+573001234567", body: "hola" });
    expect(receipt).toEqual({ messageSid: SID, status: "queued" });
    expect(calls[0]?.url).toBe(`${TWILIO_API_BASE}/Accounts/${ACCOUNT}/Messages.json`);
    expect(calls[0]?.headers.authorization).toBe(`Basic ${Buffer.from(`${ACCOUNT}:${TOKEN}`).toString("base64")}`);
    expect(calls[0]?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(calls[0]!.form)).toEqual({ To: "+573001234567", MessagingServiceSid: SERVICE, Body: "hola" });
    expect([...twilio.channels]).toEqual(["sms", "whatsapp"]);
  });

  it("signs in with an API key and sends from one number when so configured", async () => {
    const { twilio, calls } = client({ ...BASE, auth: { kind: "apiKey", keySid: `SK${"f".repeat(32)}`, keySecret: "secret-of-the-key-0123456789" }, sms: { from: "+12025550123" } });
    await twilio.send({ channel: "sms", to: "+573001234567", body: "hola" });
    expect(calls[0]?.headers.authorization).toBe(`Basic ${Buffer.from(`SK${"f".repeat(32)}:secret-of-the-key-0123456789`).toString("base64")}`);
    expect(Object.fromEntries(calls[0]!.form)).toEqual({ To: "+573001234567", From: "+12025550123", Body: "hola" });
  });

  it("prefixes WhatsApp numbers, and sends the template with its variables when there is one", async () => {
    const plain = client(BASE);
    await plain.twilio.send({ channel: "whatsapp", to: "+573001234567", body: "hola", variables: { "1": "123456" } });
    expect(Object.fromEntries(plain.calls[0]!.form)).toEqual({ To: "whatsapp:+573001234567", From: "whatsapp:+14155238886", Body: "hola" });

    const templated = client({ ...BASE, whatsapp: { from: "+14155238886", contentSid: TEMPLATE } });
    await templated.twilio.send({ channel: "whatsapp", to: "+573001234567", body: "hola", variables: { "1": "123456" } });
    expect(Object.fromEntries(templated.calls[0]!.form)).toEqual({ To: "whatsapp:+573001234567", From: "whatsapp:+14155238886", ContentSid: TEMPLATE, ContentVariables: '{"1":"123456"}' });
  });

  it("refuses a channel that is not configured before any request", async () => {
    const { twilio, calls } = client({ ...BASE, whatsapp: null });
    await expect(twilio.send({ channel: "whatsapp", to: "+573001234567", body: "hola" })).rejects.toThrow(/WhatsApp is not configured/);
    expect(calls).toHaveLength(0);
    expect([...twilio.channels]).toEqual(["sms"]);
  });

  it("a 4xx is final: the error carries the status and Twilio's code, never the number or the keys", async () => {
    const { twilio, calls } = client(BASE, [{ status: 400, body: { code: 21211, message: "The 'To' number +573001234567 is not a valid phone number.", status: 400 } }]);
    const error = (await twilio.send({ channel: "sms", to: "+573001234567", body: "hola" }).then(() => null, (caught: unknown) => caught)) as TwilioError;
    expect(error).toBeInstanceOf(TwilioError);
    expect(error.message).toBe("twilio: HTTP 400 (error 21211)");
    expect(error.twilioCode).toBe(21211);
    expect(JSON.stringify(error)).not.toMatch(/573001234567|bbbbbbbb|aaaaaaaa/);
    expect(calls).toHaveLength(1);
  });

  it("tries once more after a transport failure or a 5xx, then gives up", async () => {
    const recovered = client(BASE, [{ body: "network" }]);
    await expect(recovered.twilio.send({ channel: "sms", to: "+573001234567", body: "hola" })).resolves.toMatchObject({ messageSid: SID });
    expect(recovered.calls).toHaveLength(2);
    expect(recovered.slept).toEqual([500]);

    const down = client(BASE, [{ status: 503, body: { code: 20503 } }, { status: 503, body: { code: 20503 } }]);
    await expect(down.twilio.send({ channel: "sms", to: "+573001234567", body: "hola" })).rejects.toThrow(/HTTP 503/);
    expect(down.calls).toHaveLength(2);
  });

  it("an accepted answer that Twilio already marked failed is an error, with its error_code", async () => {
    const { twilio } = client(BASE, [{ status: 201, body: { sid: SID, status: "failed", error_code: 30008 } }]);
    await expect(twilio.send({ channel: "sms", to: "+573001234567", body: "hola" })).rejects.toThrow(/error 30008/);
  });
});
