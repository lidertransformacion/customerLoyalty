import { describe, expect, it } from "vitest";

import { EnvError } from "../../src/env";
import { testEnv } from "../helpers/env";

/** `APP_SECRETS_JSON`: the whole Secrets Manager secret as one variable (AWS, 28-Dec). */

function problems(overrides: Record<string, string | undefined>): string[] {
  try {
    testEnv(overrides);
    return [];
  } catch (error) {
    if (error instanceof EnvError) return error.problems;
    throw error;
  }
}

const TWILIO = {
  LOGIN_CODE_PROVIDER: "twilio",
  TWILIO_VERIFY_SERVICE_SID: `VA${"a".repeat(32)}`,
  TWILIO_API_KEY_SID: `SK${"b".repeat(32)}`,
  TWILIO_API_KEY_SECRET: "c".repeat(32),
};

describe("APP_SECRETS_JSON", () => {
  it("its keys are read as variables; an explicit variable wins", () => {
    const env = testEnv({ APP_SECRETS_JSON: JSON.stringify({ ...TWILIO, LOG_LEVEL: "debug" }), LOG_LEVEL: "warn" });
    expect(env.loginCodes).toMatchObject({ provider: "twilio", channel: "sms" });
    expect(env.logLevel).toBe("warn");
  });

  it("never takes the database URLs or passwords from the blob", () => {
    const env = testEnv({ APP_SECRETS_JSON: JSON.stringify({ DATABASE_URL: "postgres://owner:x@db/loyalty", DB_APP_PASSWORD: "x".repeat(48) }) });
    expect(env.databaseUrl).not.toContain("owner");
  });

  it("an empty value in the blob means unset, as in the environment", () => {
    expect(problems({ APP_SECRETS_JSON: JSON.stringify({ LOGIN_CODE_PROVIDER: "", TWILIO_VERIFY_SERVICE_SID: "", ANTHROPIC_API_KEY: "" }) })).toEqual([]);
  });

  it("refuses a blob that is not an object of strings, naming the key and never its value", () => {
    expect(problems({ APP_SECRETS_JSON: "{not json" }).join("\n")).toMatch(/APP_SECRETS_JSON is not valid JSON/);
    expect(problems({ APP_SECRETS_JSON: "[1]" }).join("\n")).toMatch(/must be a JSON object/);
    const bad = problems({ APP_SECRETS_JSON: JSON.stringify({ TWILIO_API_KEY_SECRET: 12345, "bad key": "secret-value-xyz" }) }).join("\n");
    expect(bad).toMatch(/TWILIO_API_KEY_SECRET is not a string/);
    expect(bad).toMatch(/not a variable name: bad key/);
    expect(bad).not.toContain("secret-value-xyz");
  });
});
