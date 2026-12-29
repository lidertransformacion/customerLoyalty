import { describe, expect, it } from "vitest";

import {
  cleanCode,
  cleanInviteCode,
  cleanName,
  cleanPhone,
  codeProblem,
  consentsFrom,
  contactProblem,
  destinationAfterEntering,
  EMPTY_SIGNUP,
  inviteProblem,
  nameProblem,
  normaliseCedula,
  normaliseContact,
  phoneProblem,
  phoneProofExpired,
  phoneProofFrom,
  signupProblems,
  signupProblemsFromFailure,
  signupRequest,
  type PhoneProof,
  type SignupForm,
} from "./forms";

const GOOD: SignupForm = {
  ...EMPTY_SIGNUP,
  name: "Ana María",
  lastName: "Gómez",
  inviteCode: "amigos-93",
  accept: true,
};

/** What `/auth/code/login` gives a number without an account: the sign-up carries it. */
const PROOF: PhoneProof = { outcome: "new_phone", phone: "+573001234567", phoneProof: "p".repeat(43), expiresAt: "2026-12-29T15:10:00.000Z" };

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

});

describe("the mobile and its code (29-Dec)", () => {
  it("keeps the digits and a leading plus, nothing else", () => {
    expect(cleanPhone(" 300 123-4567 ")).toBe("3001234567");
    expect(cleanPhone("+57 (300) 123 4567")).toBe("+573001234567");
    expect(cleanPhone("abc")).toBe("");
  });

  it("only refuses what any country would: empty, or too few or too many digits; the server reads the rest", () => {
    expect(phoneProblem("")).toBe("required");
    expect(phoneProblem("   ")).toBe("required");
    expect(phoneProblem("12345")).toBe("invalid");
    expect(phoneProblem("1".repeat(16))).toBe("invalid");
    expect(phoneProblem("3001234567")).toBeNull();
    expect(phoneProblem("+52 55 1234 5678")).toBeNull();
    expect(phoneProblem("601234")).toBeNull();
  });

  it("the code is six digits, however they were typed", () => {
    expect(cleanCode(" 12 34 56 ")).toBe("123456");
    expect(cleanCode("1234567")).toBe("123456");
    expect(cleanCode("12a3")).toBe("123");
    expect(codeProblem("")).toBe("required");
    expect(codeProblem("12345")).toBe("invalid");
    expect(codeProblem("123 456")).toBeNull();
  });

  it("reads the proof out of the router's state and nothing that is not one", () => {
    expect(phoneProofFrom({ proof: PROOF })).toEqual(PROOF);
    expect(phoneProofFrom({ proof: { ...PROOF, outcome: "signed_in" } })).toBeNull();
    expect(phoneProofFrom({ proof: { ...PROOF, phoneProof: 7 } })).toBeNull();
    for (const state of [null, undefined, {}, { proof: null }, { proof: "x" }, "x"]) expect(phoneProofFrom(state)).toBeNull();
  });

  it("knows when the proof's time is up", () => {
    const at = Date.parse(PROOF.expiresAt);
    expect(phoneProofExpired(PROOF, at - 1000)).toBe(false);
    expect(phoneProofExpired(PROOF, at)).toBe(true);
    expect(phoneProofExpired({ ...PROOF, expiresAt: "nonsense" }, at)).toBe(true);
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
});

describe("the contacts of an account", () => {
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
    expect(signupProblems(EMPTY_SIGNUP, { inviteRequired: true })).toEqual({ name: "required", lastName: "required", inviteCode: "required", accept: "required" });
    expect(signupProblems(EMPTY_SIGNUP, { inviteRequired: false })).not.toHaveProperty("inviteCode");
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

  it("sends the policy version shown, the cleaned name and code, the mobile and its proof as the server gave them, and never a balance", () => {
    const request = signupRequest(GOOD, PROOF, { policyVersion: "2026-11", inviteRequired: true, locale: "es" });
    expect(request).toEqual({
      name: "Ana María Gómez",
      phone: "+573001234567",
      phoneProof: PROOF.phoneProof,
      inviteCode: "AMIGOS-93",
      policyVersion: "2026-11",
      consents: consentsFrom(GOOD),
      locale: "es",
    });
    expect(Object.keys(request)).not.toContain("cerezas");
    expect(Object.keys(request)).not.toContain("level");
    expect(signupRequest({ ...GOOD, inviteCode: " " }, PROOF, { policyVersion: "2026-11", inviteRequired: false, locale: "en" })).not.toHaveProperty("inviteCode");
  });
});

describe("where the server's refusals land", () => {
  const none = {};

  it("a weak password belongs to no field of the form: there is no password at the door (21-Dec)", () => {
    expect(signupProblemsFromFailure({ code: "weak_password", fields: { password: "common" } })).toEqual({});
  });

  it("a phone that already has an account, or a spent proof, on the phone: the screen goes back to the code", () => {
    expect(signupProblemsFromFailure({ code: "phone_taken", fields: none })).toEqual({ phone: "invalid" });
    expect(signupProblemsFromFailure({ code: "phone_proof_invalid", fields: none })).toEqual({ phone: "invalid" });
    expect(signupProblemsFromFailure({ code: "validation_failed", fields: { phoneProof: "required" } })).toEqual({ phone: "required" });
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
    expect(signupProblemsFromFailure({ code: "validation_failed", fields: { name: "too_short", phone: "invalid", "consents.terms": "required", something: "unknown" } })).toEqual({
      name: "too_short",
      phone: "invalid",
      accept: "required",
    });
  });

  it("what belongs to no field comes back empty, to be said as a note", () => {
    for (const code of ["rate_limited", "network", "maintenance", "feature_off", "internal"]) expect(signupProblemsFromFailure({ code, fields: none })).toEqual({});
  });
});

describe("after signing in", () => {
  it("goes where the person was going when the session ended", () => {
    expect(destinationAfterEntering({ from: "/settings" })).toBe("/settings");
    expect(destinationAfterEntering({ from: "/item/fil-paz-12" })).toBe("/item/fil-paz-12");
    expect(destinationAfterEntering({ from: "/menu?sede=zona-g" })).toBe("/menu?sede=zona-g");
  });

  it("and to Home when there is nowhere, or it was one of the doors", () => {
    for (const state of [null, undefined, {}, { from: 7 }, { from: "/" }, { from: "/login" }, { from: "/signup?i=EQUIPO" }, { from: "/welcome" }]) {
      expect(destinationAfterEntering(state)).toBe("/home");
    }
  });

  it("never leaves the app", () => {
    for (const from of ["https://example.com", "//example.com", "javascript:alert(1)", "/\\example.com"]) expect(destinationAfterEntering({ from })).toBe("/home");
  });
});
