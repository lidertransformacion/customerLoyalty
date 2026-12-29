import { describe, expect, it } from "vitest";

import { EnvError } from "../../src/env";
import { testEnv } from "../helpers/env";

/** The door's configuration (29-Dec): the sender of codes, the countries, the caps and the human check. */

function problems(overrides: Record<string, string | undefined>): string[] {
  try {
    testEnv(overrides);
    return [];
  } catch (error) {
    if (error instanceof EnvError) return error.problems;
    throw error;
  }
}

const VERIFY = {
  LOGIN_CODE_PROVIDER: "twilio",
  TWILIO_VERIFY_SERVICE_SID: `VA${"a".repeat(32)}`,
  TWILIO_API_KEY_SID: `SK${"b".repeat(32)}`,
  TWILIO_API_KEY_SECRET: "c".repeat(32),
};

describe("LOGIN_CODE_PROVIDER", () => {
  it("empty: no sender, and the door is closed", () => {
    const env = testEnv({});
    expect(env.loginCodes).toBeNull();
  });

  it("twilio: the Verify service and the API key, by SMS unless LOGIN_CODE_CHANNEL says WhatsApp", () => {
    expect(testEnv(VERIFY).loginCodes).toEqual({ provider: "twilio", channel: "sms", verify: { serviceSid: VERIFY.TWILIO_VERIFY_SERVICE_SID, keySid: VERIFY.TWILIO_API_KEY_SID, keySecret: VERIFY.TWILIO_API_KEY_SECRET } });
    expect(testEnv({ ...VERIFY, LOGIN_CODE_CHANNEL: "whatsapp" }).loginCodes).toMatchObject({ channel: "whatsapp" });
    expect(problems({ ...VERIFY, LOGIN_CODE_CHANNEL: "pigeon" }).join("\n")).toMatch(/LOGIN_CODE_CHANNEL/);
  });

  it("twilio without its three values, or with values of the wrong shape, does not start", () => {
    const missing = problems({ LOGIN_CODE_PROVIDER: "twilio" });
    expect(missing).toEqual(expect.arrayContaining([expect.stringMatching(/TWILIO_VERIFY_SERVICE_SID is missing/), expect.stringMatching(/TWILIO_API_KEY_SID is missing/), expect.stringMatching(/TWILIO_API_KEY_SECRET is missing/)]));
    expect(problems({ ...VERIFY, TWILIO_VERIFY_SERVICE_SID: `MG${"a".repeat(32)}` }).join("\n")).toMatch(/TWILIO_VERIFY_SERVICE_SID/);
    expect(problems({ ...VERIFY, TWILIO_API_KEY_SID: `AC${"b".repeat(32)}` }).join("\n")).toMatch(/TWILIO_API_KEY_SID/);
    expect(problems({ ...VERIFY, TWILIO_API_KEY_SECRET: "short" }).join("\n")).toMatch(/TWILIO_API_KEY_SECRET/);
    // the problem names the variable, never its value
    expect(problems({ ...VERIFY, TWILIO_API_KEY_SECRET: "short" }).join("\n")).not.toContain("short");
  });

  it("refuses the account's auth token: Verify signs in with an API key", () => {
    expect(problems({ ...VERIFY, TWILIO_AUTH_TOKEN: "d".repeat(32) }).join("\n")).toMatch(/TWILIO_AUTH_TOKEN is not used/);
  });

  it("the Twilio values without the provider are a mistake worth stopping for", () => {
    expect(problems({ TWILIO_VERIFY_SERVICE_SID: VERIFY.TWILIO_VERIFY_SERVICE_SID }).join("\n")).toMatch(/TWILIO_VERIFY_SERVICE_SID is set but LOGIN_CODE_PROVIDER is not twilio/);
    expect(problems({ LOGIN_CODE_CHANNEL: "sms" }).join("\n")).toMatch(/LOGIN_CODE_CHANNEL is set but/);
  });

  it("log: the development sender, refused in production", () => {
    expect(testEnv({ LOGIN_CODE_PROVIDER: "log" }).loginCodes).toEqual({ provider: "log" });
    expect(problems({ NODE_ENV: "production", LOGIN_CODE_PROVIDER: "log", DATABASE_SSL: "require" }).join("\n")).toMatch(/LOGIN_CODE_PROVIDER=log is for development only/);
    expect(problems({ LOGIN_CODE_PROVIDER: "carrier-pigeon" }).join("\n")).toMatch(/LOGIN_CODE_PROVIDER must be empty/);
  });
});

describe("OTP_ALLOWED_COUNTRIES and OTP_DAILY_LIMIT", () => {
  it("Colombia alone by default, the house's cap by default", () => {
    const env = testEnv({});
    expect(env.otp).toEqual({ allowedCountries: ["CO"], dailyLimit: 50, turnstile: null, emailDoor: false });
  });

  it("29-Dec: LOGIN_CODE_EMAIL=on opens the email door; anything but on/off is a mistake", () => {
    expect(testEnv({ LOGIN_CODE_EMAIL: "on" }).otp.emailDoor).toBe(true);
    expect(testEnv({ LOGIN_CODE_EMAIL: "off" }).otp.emailDoor).toBe(false);
    expect(problems({ LOGIN_CODE_EMAIL: "yes" }).join("\n")).toMatch(/LOGIN_CODE_EMAIL/);
  });

  it("a list of ISO codes, in any case, with the first as the selector's default; unknown ones are refused", () => {
    expect(testEnv({ OTP_ALLOWED_COUNTRIES: " co, MX ,cr,CL " }).otp.allowedCountries).toEqual(["CO", "MX", "CR", "CL"]);
    expect(problems({ OTP_ALLOWED_COUNTRIES: "CO,XX" }).join("\n")).toMatch(/OTP_ALLOWED_COUNTRIES/);
    expect(problems({ OTP_ALLOWED_COUNTRIES: "Colombia" }).join("\n")).toMatch(/OTP_ALLOWED_COUNTRIES/);
    expect(problems({ OTP_ALLOWED_COUNTRIES: "" }).join("\n")).toBe("");
  });

  it("the cap is a whole number of codes a day", () => {
    expect(testEnv({ OTP_DAILY_LIMIT: "1200" }).otp.dailyLimit).toBe(1200);
    expect(problems({ OTP_DAILY_LIMIT: "0" }).join("\n")).toMatch(/OTP_DAILY_LIMIT/);
    expect(problems({ OTP_DAILY_LIMIT: "many" }).join("\n")).toMatch(/OTP_DAILY_LIMIT/);
  });
});

describe("TURNSTILE_*", () => {
  const KEYS = { TURNSTILE_SECRET_KEY: "0x4AAAAAAAsecretsecretsecret", TURNSTILE_SITE_KEY: "0x4AAAAAAAsitesite" };

  it("both keys: the human check is on; the site key is the one the app gets", () => {
    expect(testEnv(KEYS).otp.turnstile).toEqual({ secretKey: KEYS.TURNSTILE_SECRET_KEY, siteKey: KEYS.TURNSTILE_SITE_KEY });
  });

  it("one key without the other, or keys that do not look like keys, do not start", () => {
    expect(problems({ TURNSTILE_SECRET_KEY: KEYS.TURNSTILE_SECRET_KEY }).join("\n")).toMatch(/go together/);
    expect(problems({ TURNSTILE_SITE_KEY: KEYS.TURNSTILE_SITE_KEY }).join("\n")).toMatch(/go together/);
    expect(problems({ ...KEYS, TURNSTILE_SECRET_KEY: "short" }).join("\n")).toMatch(/do not look like Turnstile keys/);
  });
});
