import { describe, expect, it } from "vitest";

import { createTurnstileVerifier, TURNSTILE_VERIFY_URL } from "../../src/otp/turnstile";

/** Cloudflare Turnstile's siteverify, through a fake `fetch`. */

function fetchAnswering(answers: ({ status: number; body: unknown } | "throw")[]) {
  const calls: { url: string; body: string }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body) });
    const next = answers.shift();
    if (next === undefined || next === "throw") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("createTurnstileVerifier", () => {
  it("asks Cloudflare with the secret, the token and the visitor's address; `success: true` is the only yes", async () => {
    const { fetchImpl, calls } = fetchAnswering([
      { status: 200, body: { success: true, challenge_ts: "2026-12-29T10:00:00Z", hostname: "app.example" } },
      { status: 200, body: { success: false, "error-codes": ["invalid-input-response"] } },
    ]);
    const verifier = createTurnstileVerifier("0x4AAAAAAA-secret-key-value", { fetch: fetchImpl, timeoutMs: 1000 });
    expect(await verifier.verify({ token: "the-widget-token", ip: "203.0.113.5" })).toBe(true);
    expect(await verifier.verify({ token: "a-bad-token", ip: undefined })).toBe(false);
    expect(calls[0]?.url).toBe(TURNSTILE_VERIFY_URL);
    expect(calls[0]?.body).toBe("secret=0x4AAAAAAA-secret-key-value&response=the-widget-token&remoteip=203.0.113.5");
    expect(calls[1]?.body).toBe("secret=0x4AAAAAAA-secret-key-value&response=a-bad-token");
  });

  it("nobody passes when Cloudflare errs, answers nonsense or does not answer", async () => {
    const { fetchImpl } = fetchAnswering([{ status: 500, body: { success: true } }, { status: 200, body: { success: "true" } }, { status: 200, body: [] }, "throw"]);
    const verifier = createTurnstileVerifier("0x4AAAAAAA-secret-key-value", { fetch: fetchImpl, timeoutMs: 1000 });
    for (let index = 0; index < 4; index += 1) expect(await verifier.verify({ token: "token", ip: undefined }), `answer ${index}`).toBe(false);
  });

  it("an empty or absurd token is refused without a request", async () => {
    const { fetchImpl, calls } = fetchAnswering([]);
    const verifier = createTurnstileVerifier("0x4AAAAAAA-secret-key-value", { fetch: fetchImpl });
    expect(await verifier.verify({ token: "", ip: undefined })).toBe(false);
    expect(await verifier.verify({ token: "x".repeat(2049), ip: undefined })).toBe(false);
    expect(await verifier.verify({ token: 42 as unknown as string, ip: undefined })).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
