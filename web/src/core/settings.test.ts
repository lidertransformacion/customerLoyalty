import type { ContactView } from "@/src/contract/api";
import { describe, expect, it } from "vitest";

import { consentLine, contactOf, initialOf } from "./settings";

const AT = "2026-11-30T15:00:00.000Z";

function contact(kind: ContactView["kind"], masked: string): ContactView {
  return { id: `${kind}-1`, kind, masked, verified: false, createdAt: AT };
}

describe("consentLine", () => {
  it("says nothing but 'off' when the member never answered", () => {
    expect(consentLine({ granted: false, at: null, policyVersion: null })).toEqual({ kind: "never" });
  });

  it("keeps the date of the last change, on or off", () => {
    expect(consentLine({ granted: true, at: AT, policyVersion: "v1" })).toEqual({ kind: "on", at: AT });
    expect(consentLine({ granted: false, at: AT, policyVersion: "v1" })).toEqual({ kind: "off", at: AT });
  });
});

describe("contactOf", () => {
  it("finds the contact of that kind or null", () => {
    const list = [contact("email", "s•••@gmail.com")];
    expect(contactOf(list, "email")?.masked).toBe("s•••@gmail.com");
    expect(contactOf(list, "phone")).toBeNull();
    expect(contactOf([], "email")).toBeNull();
  });
});

describe("initialOf", () => {
  it("takes the first letter, upper case, and survives an empty name", () => {
    expect(initialOf("prueba Comandas")).toBe("P");
    expect(initialOf("  Ñusta")).toBe("Ñ");
    expect(initialOf("")).toBe("·");
  });
});
