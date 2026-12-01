import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/src/data/rules";
import { describe, expect, it } from "vitest";

import {
  cedulaProblem,
  cleanInviteCode,
  cleanName,
  cleanResetCode,
  consentsFrom,
  contactProblem,
  destinationAfterEntering,
  EMPTY_SIGNUP,
  fieldOfFailure,
  inviteProblem,
  nameProblem,
  normaliseCedula,
  normaliseContact,
  passwordProblem,
  resetCodeProblem,
  signupProblems,
  signupProblemsFromFailure,
  signupRequest,
  typedPasswordProblem,
  type SignupForm,
} from "./forms";

const GOOD: SignupForm = {
  ...EMPTY_SIGNUP,
  name: "Ana María Gómez",
  cedula: "1.032.456.789",
  password: "cafe-tostado-7",
  inviteCode: "amigos-93",
  accept: true,
};

describe("the name", () => {
  it("is kept as the server keeps it", () => {
    expect(cleanName("  Ana   María \n Gómez ")).toBe("Ana María Gómez");
  });

  it("needs two characters and fits in eighty", () => {
    expect(nameProblem("")).toBe("required");
    expect(nameProblem("   ")).toBe("required");
    expect(nameProblem("A")).toBe("too_short");
    expect(nameProblem("Lu")).toBeNull();
    expect(nameProblem("x".repeat(80))).toBeNull();
    expect(nameProblem("x".repeat(81))).toBe("too_long");
  });
});

describe("the cedula, read the way the server reads it", () => {
  it("accepts 6 to 10 digits, with or without separators and leading zeros", () => {
    expect(normaliseCedula("1.032.456.789")).toBe("1032456789");
    expect(normaliseCedula(" 52 345 678 ")).toBe("52345678");
    expect(normaliseCedula("0052345678")).toBe("52345678");
    expect(normaliseCedula("123456")).toBe("123456");
  });

  it("refuses letters, too few or too many digits, a 10-digit number that does not start with 1, and one digit repeated", () => {
    for (const value of ["", "12345", "12345678901", "5234567A", "2032456789", "11111111", "000000"]) expect(normaliseCedula(value)).toBeNull();
  });

  it("says what is wrong in one word", () => {
    expect(cedulaProblem("")).toBe("required");
    expect(cedulaProblem("abc")).toBe("invalid");
    expect(cedulaProblem("52.345.678")).toBeNull();
  });
});

describe("a new password", () => {
  it("uses the lengths of the shared rules", () => {
    expect(passwordProblem("")).toBe("required");
    expect(passwordProblem("x".repeat(PASSWORD_MIN_LENGTH - 1))).toBe("too_short");
    expect(passwordProblem("x".repeat(PASSWORD_MIN_LENGTH))).toBeNull();
    expect(passwordProblem("x".repeat(PASSWORD_MAX_LENGTH))).toBeNull();
    expect(passwordProblem("x".repeat(PASSWORD_MAX_LENGTH + 1))).toBe("too_long");
  });

  it("counts characters, not bytes", () => {
    expect(passwordProblem("ñandú☕☕☕")).toBeNull();
    expect(passwordProblem("☕☕☕☕☕☕☕")).toBe("too_short");
  });

  it("cannot carry the cedula, however it was typed", () => {
    expect(passwordProblem("mi1032456789!", "1.032.456.789")).toBe("contains_cedula");
    expect(passwordProblem("cc 1.032.456.789", "1032456789")).toBe("contains_cedula");
    expect(passwordProblem("cafe-tostado-7", "1032456789")).toBeNull();
    // too short to be a cedula: nothing to compare with
    expect(passwordProblem("abcd1234", "1234")).toBeNull();
  });

  it("is judged short before it is judged for the cedula, like the server", () => {
    expect(passwordProblem("123456", "123456")).toBe("too_short");
  });

  it("to sign in, anything typed is sent", () => {
    expect(typedPasswordProblem("")).toBe("required");
    expect(typedPasswordProblem("x")).toBeNull();
  });
});

describe("codes", () => {
  it("an invite code is upper case without spaces, and only asked for while the house requires it", () => {
    expect(cleanInviteCode(" amigos-93 ")).toBe("AMIGOS-93");
    expect(inviteProblem("", true)).toBe("required");
    expect(inviteProblem("   ", true)).toBe("required");
    expect(inviteProblem("", false)).toBeNull();
    expect(inviteProblem("EQUIPO", true)).toBeNull();
    expect(inviteProblem("X".repeat(65), false)).toBe("too_long");
  });

  it("the counter's code is eight letters and numbers, however it was dictated", () => {
    expect(cleanResetCode(" k7mq-2xpz ")).toBe("K7MQ2XPZ");
    expect(resetCodeProblem("")).toBe("required");
    expect(resetCodeProblem("K7MQ 2XPZ")).toBeNull();
    expect(resetCodeProblem("K7MQ2XP")).toBe("invalid");
    expect(resetCodeProblem("K7MQ2XPZ9")).toBe("invalid");
    expect(resetCodeProblem("K7MQ2XP!")).toBe("invalid");
  });
});

describe("a way to get the account back", () => {
  it("a Colombian mobile gets its prefix; any other number needs its own", () => {
    expect(normaliseContact("phone", "300 123 4567")).toBe("+573001234567");
    expect(normaliseContact("phone", "+57 (300) 123-4567")).toBe("+573001234567");
    expect(normaliseContact("phone", "+34612345678")).toBe("+34612345678");
    expect(normaliseContact("phone", "1234567")).toBeNull();
    expect(normaliseContact("phone", "6011234567")).toBeNull();
  });

  it("an email is trimmed and lower case", () => {
    expect(normaliseContact("email", "  Ana@Example.COM ")).toBe("ana@example.com");
    expect(normaliseContact("email", "ana@example")).toBeNull();
    expect(normaliseContact("email", "ana example.com")).toBeNull();
  });

  it("says what is wrong in one word", () => {
    expect(contactProblem("phone", "")).toBe("required");
    expect(contactProblem("phone", "12")).toBe("invalid");
    expect(contactProblem("email", "ana@example.com")).toBeNull();
  });
});

describe("the sign-up form", () => {
  it("starts with every optional box unticked", () => {
    expect(EMPTY_SIGNUP.accept).toBe(false);
    expect([EMPTY_SIGNUP.personalisation, EMPTY_SIGNUP.whatsapp, EMPTY_SIGNUP.email, EMPTY_SIGNUP.sms]).toEqual([false, false, false, false]);
  });

  it("a good form has nothing wrong", () => {
    expect(signupProblems(GOOD, { inviteRequired: true })).toEqual({});
  });

  it("an empty form names every field, and the invitation only while it is required", () => {
    expect(signupProblems(EMPTY_SIGNUP, { inviteRequired: true })).toEqual({ name: "required", cedula: "required", password: "required", inviteCode: "required", accept: "required" });
    expect(signupProblems(EMPTY_SIGNUP, { inviteRequired: false })).not.toHaveProperty("inviteCode");
  });

  it("checks the password against the cedula typed in the same form", () => {
    expect(signupProblems({ ...GOOD, password: "x1032456789x" }, { inviteRequired: true })).toEqual({ password: "contains_cedula" });
  });

  it("the one required box becomes the three purposes it covers; the optional ones are whatever was ticked", () => {
    expect(consentsFrom({ ...GOOD, whatsapp: true })).toEqual({
      adult: true,
      data_treatment: true,
      terms: true,
      personalisation: false,
      marketing_whatsapp: true,
      marketing_email: false,
      marketing_sms: false,
    });
  });

  it("sends the policy version shown, the cleaned name and code, and never a balance", () => {
    const request = signupRequest(GOOD, { policyVersion: "2026-11", inviteRequired: true, locale: "es" });
    expect(request).toEqual({
      name: "Ana María Gómez",
      cedula: "1.032.456.789",
      password: "cafe-tostado-7",
      inviteCode: "AMIGOS-93",
      policyVersion: "2026-11",
      consents: consentsFrom(GOOD),
      locale: "es",
    });
    expect(Object.keys(request)).not.toContain("cerezas");
    expect(Object.keys(request)).not.toContain("level");
    expect(signupRequest({ ...GOOD, inviteCode: " " }, { policyVersion: "2026-11", inviteRequired: false, locale: "en" })).not.toHaveProperty("inviteCode");
  });
});

describe("where the server's refusals land", () => {
  const none = {};

  it("a weak password on the password, with the server's reason", () => {
    expect(signupProblemsFromFailure({ code: "weak_password", fields: { password: "common" } })).toEqual({ password: "common" });
    expect(signupProblemsFromFailure({ code: "weak_password", fields: none })).toEqual({ password: "invalid" });
  });

  it("a cedula that already has an account on the cedula", () => {
    expect(signupProblemsFromFailure({ code: "cedula_taken", fields: none })).toEqual({ cedula: "invalid" });
  });

  it("the invitation on its field", () => {
    expect(signupProblemsFromFailure({ code: "invite_required", fields: none })).toEqual({ inviteCode: "required" });
    expect(signupProblemsFromFailure({ code: "invite_invalid", fields: none })).toEqual({ inviteCode: "invalid" });
  });

  it("the box and the policy on the box", () => {
    expect(signupProblemsFromFailure({ code: "consent_required", fields: none })).toEqual({ accept: "required" });
    expect(signupProblemsFromFailure({ code: "policy_outdated", fields: none })).toEqual({ accept: "required" });
  });

  it("validation errors on each field the server named", () => {
    expect(signupProblemsFromFailure({ code: "validation_failed", fields: { name: "too_short", cedula: "invalid", "consents.terms": "required", something: "unknown" } })).toEqual({
      name: "too_short",
      cedula: "invalid",
      accept: "required",
    });
  });

  it("what belongs to no field comes back empty, to be said as a note", () => {
    for (const code of ["rate_limited", "network", "maintenance", "feature_off", "internal"]) expect(signupProblemsFromFailure({ code, fields: none })).toEqual({});
  });

  it("a weak new password lands on the new password of a reset or a change", () => {
    expect(fieldOfFailure({ code: "weak_password", fields: { password: "contains_cedula" } }, ["cedula", "code", "newPassword"])).toEqual({ newPassword: "contains_cedula" });
    expect(fieldOfFailure({ code: "validation_failed", fields: { cedula: "invalid", other: "invalid" } }, ["cedula", "code", "newPassword"])).toEqual({ cedula: "invalid" });
    expect(fieldOfFailure({ code: "reset_code_invalid", fields: none }, ["cedula", "code", "newPassword"])).toEqual({});
  });
});

describe("after signing in", () => {
  it("goes where the person was going when the session ended", () => {
    expect(destinationAfterEntering({ from: "/settings" })).toBe("/settings");
    expect(destinationAfterEntering({ from: "/item/fil-paz-12" })).toBe("/item/fil-paz-12");
    expect(destinationAfterEntering({ from: "/menu?sede=zona-g" })).toBe("/menu?sede=zona-g");
  });

  it("and to Home when there is nowhere, or it was one of the doors", () => {
    for (const state of [null, undefined, {}, { from: 7 }, { from: "/" }, { from: "/login" }, { from: "/signup?i=EQUIPO" }, { from: "/reset" }, { from: "/welcome" }]) {
      expect(destinationAfterEntering(state)).toBe("/home");
    }
  });

  it("never leaves the app", () => {
    for (const from of ["https://example.com", "//example.com", "javascript:alert(1)", "/\\example.com"]) expect(destinationAfterEntering({ from })).toBe("/home");
  });
});
