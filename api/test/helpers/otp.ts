import type { LoginCodeResponse, LoginWithCodeResponse, MemberSessionResponse, SignupRequest } from "@/src/contract/api";

import { OtpSendError, type OtpCheckResult, type OtpProvider, type OtpSendFailure } from "../../src/otp";
import type { TurnstileVerifier } from "../../src/otp";
import type { TestApp, TestClient } from "./app";

/**
 * The door by phone, as the tests drive it (29-Dec). `fakeOtp()` stands in for Twilio Verify: it
 * records every code it would have sent and judges a check the way Verify would, so a test can
 * type the right code, a wrong one, an expired one, or make the sender fail. Nothing reaches a
 * network.
 */

export type Sent = { to: string; kind: "phone" | "email"; locale: string; code: string };

export type FakeOtp = OtpProvider & {
  /** Every code "sent", oldest first. */
  sent: Sent[];
  /** The code the next `start` hands out (default a fresh six digits each time). */
  nextCode: string | null;
  /** Make the next `start` fail this way. Cleared after one use. */
  failSendWith: OtpSendFailure | null;
  /** Make every `check` answer this instead of judging the code. Cleared with `reset()`. */
  forceCheck: OtpCheckResult | "throw" | null;
  /** Codes still open, by number. */
  open: Map<string, { code: string; attempts: number }>;
  /** The last code sent to that number, to type it. */
  codeFor: (to: string) => string;
  reset: () => void;
};

let codeCounter = 0;

export function fakeOtp(channel: "sms" | "whatsapp" = "sms"): FakeOtp {
  const fake: FakeOtp = {
    channel,
    sent: [],
    nextCode: null,
    failSendWith: null,
    forceCheck: null,
    open: new Map(),
    codeFor: (to) => {
      const last = [...fake.sent].reverse().find((item) => item.to === to);
      if (!last) throw new Error(`no code was sent to ${to}`);
      return last.code;
    },
    reset: () => {
      fake.sent.length = 0;
      fake.nextCode = null;
      fake.failSendWith = null;
      fake.forceCheck = null;
      fake.open.clear();
    },
    async start({ to, kind, locale }) {
      if (fake.failSendWith) {
        const reason = fake.failSendWith;
        fake.failSendWith = null;
        const codes: Record<OtpSendFailure, number | null> = { invalid_number: 60200, too_many: 60203, blocked: 60605, failed: null };
        throw new OtpSendError(reason, codes[reason], reason === "failed" ? 500 : reason === "too_many" ? 429 : 400);
      }
      codeCounter += 1;
      const code = fake.nextCode ?? String(100_000 + (codeCounter % 900_000)).padStart(6, "0");
      fake.nextCode = null;
      fake.sent.push({ to, kind, locale, code });
      fake.open.set(to, { code, attempts: 0 });
      // a code to an email travels by email, whatever the mobile channel is
      return { sid: `VE${"0".repeat(26)}${String(codeCounter).padStart(6, "0")}`, channel: kind === "email" ? "email" : channel };
    },
    async check({ to, code }) {
      if (fake.forceCheck === "throw") throw new OtpSendError("failed", null, 503);
      if (fake.forceCheck) return fake.forceCheck;
      const entry = fake.open.get(to);
      if (!entry) return "expired";
      if (entry.attempts >= 5) return "too_many";
      entry.attempts += 1;
      if (entry.code !== code) return "wrong";
      fake.open.delete(to);
      return "approved";
    },
  };
  return fake;
}

/** A human check that says what the test tells it to, and records the tokens it saw. */
export function fakeTurnstile(verdict = true): TurnstileVerifier & { seen: string[]; verdict: boolean } {
  const fake = {
    seen: [] as string[],
    verdict,
    async verify({ token }: { token: string; ip: string | undefined }) {
      fake.seen.push(token);
      return fake.verdict;
    },
  };
  return fake;
}

let phoneCounter = 0;
/** A fresh Colombian mobile (national digits), so the unique index never trips between tests. */
export function freshPhone(): string {
  phoneCounter += 1;
  return `3${String(100_000_000 + phoneCounter).slice(-9)}`;
}

/** `+57` + the national digits: how the server keeps a Colombian mobile. */
export function e164(nationalDigits: string): string {
  return nationalDigits.startsWith("+") ? nationalDigits : `+57${nationalDigits}`;
}

/** Asks for a code and types it: the proof for a number nobody has, or the session of the account that has it. */
export async function passTheDoor(t: TestApp, otp: FakeOtp, browser: TestClient, phone: string, options: { country?: string; turnstileToken?: string } = {}): Promise<LoginWithCodeResponse> {
  const asked = await browser.post<LoginCodeResponse>("/auth/code", { phone, country: options.country ?? "CO", ...(options.turnstileToken ? { turnstileToken: options.turnstileToken } : {}) });
  if (asked.status !== 200) throw new Error(`asking for a code: ${asked.status} ${asked.error?.code ?? ""} ${JSON.stringify(asked.error?.fields ?? asked.error?.details ?? "")}`);
  const entered = await browser.post<LoginWithCodeResponse>("/auth/code/login", { phone: asked.body.phone, code: otp.codeFor(asked.body.phone!) });
  if (entered.status !== 200) throw new Error(`typing the code: ${entered.status} ${entered.error?.code ?? ""}`);
  return entered.body;
}

/** A whole, valid sign-up form for a number that just passed the door: the required box ticked, the optional ones unticked. */
export function signupWithProof(proof: { phone: string; phoneProof: string }, overrides: Omit<Partial<SignupRequest>, "consents"> & { consents?: Partial<SignupRequest["consents"]> } = {}): SignupRequest {
  const { consents, ...rest } = overrides;
  return {
    name: "Laura Gómez",
    phone: proof.phone,
    phoneProof: proof.phoneProof,
    policyVersion: "test-1",
    ...rest,
    consents: { adult: true, data_treatment: true, terms: true, personalisation: false, marketing_whatsapp: false, marketing_email: false, marketing_sms: false, ...consents },
  };
}

/** The proof for a fresh number: code asked, code typed, `new_phone`. */
export async function freshProof(t: TestApp, otp: FakeOtp, browser: TestClient = t.client(), phone = freshPhone()): Promise<{ phone: string; phoneProof: string }> {
  const outcome = await passTheDoor(t, otp, browser, phone);
  if (outcome.outcome !== "new_phone") throw new Error(`expected new_phone for ${phone}, got ${outcome.outcome}`);
  return { phone: outcome.phone, phoneProof: outcome.phoneProof };
}

/** An account made through the door, signed in on `browser`. */
export async function signUpByPhone(t: TestApp, otp: FakeOtp, options: { phone?: string; name?: string; inviteCode?: string; browser?: TestClient; policyVersion?: string } = {}): Promise<{ phone: string; member: MemberSessionResponse["member"]; browser: TestClient }> {
  const browser = options.browser ?? t.client();
  const proof = await freshProof(t, otp, browser, options.phone ?? freshPhone());
  const res = await browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(proof, { ...(options.name ? { name: options.name } : {}), ...(options.inviteCode ? { inviteCode: options.inviteCode } : {}), ...(options.policyVersion ? { policyVersion: options.policyVersion } : {}) }));
  if (res.status !== 201) throw new Error(`sign-up: ${res.status} ${res.error?.code ?? ""} ${JSON.stringify(res.error?.fields ?? "")}`);
  return { phone: proof.phone, member: res.body.member, browser };
}
