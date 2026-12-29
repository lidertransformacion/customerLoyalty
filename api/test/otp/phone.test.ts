import { describe, expect, it } from "vitest";

import { dialCodeOf, isKnownCountry, parsePhone, phoneHmac } from "../../src/lib/phone";

describe("parsePhone", () => {
  it("reads a Colombian mobile typed any usual way, with the selector on Colombia", () => {
    for (const typed of ["3001234567", "300 123 4567", "300-123-4567", "(300) 123 45 67", "+57 300 123 4567", "+573001234567", " 300.123.4567 "]) {
      expect(parsePhone(typed, "CO"), typed).toEqual({ e164: "+573001234567", country: "CO", last4: "4567" });
    }
  });

  it("a number with its `+` says its own country, whatever the selector", () => {
    expect(parsePhone("+52 55 1234 5678", "CO")).toEqual({ e164: "+525512345678", country: "MX", last4: "5678" });
    expect(parsePhone("+506 8312 3456", "CO")).toEqual({ e164: "+50683123456", country: "CR", last4: "3456" });
    expect(parsePhone("+56 9 6123 4567", "CO")).toEqual({ e164: "+56961234567", country: "CL", last4: "4567" });
    expect(parsePhone("+1 415 555 2671", "CO")).toEqual({ e164: "+14155552671", country: "US", last4: "2671" });
  });

  it("without a `+`, the selector's country reads the digits", () => {
    expect(parsePhone("55 1234 5678", "MX")?.e164).toBe("+525512345678");
    expect(parsePhone("8312 3456", "CR")?.e164).toBe("+50683123456");
    expect(parsePhone("9 6123 4567", "CL")?.e164).toBe("+56961234567");
    // the same digits are not a valid number of Colombia
    expect(parsePhone("8312 3456", "CO")).toBeNull();
  });

  it("refuses what cannot receive a text: landlines, short or invalid numbers, letters", () => {
    for (const bad of ["", "   ", "6011234567", "+57 601 123 4567", "12345", "300123456", "30012345678", "+0573001234567", "tres cero cero", "300123456a", "+5730012345678901234", "x".repeat(41)]) {
      expect(parsePhone(bad, "CO"), JSON.stringify(bad)).toBeNull();
    }
    // a premium or toll-free US number is not a mobile
    expect(parsePhone("+1 800 555 0199", "CO")).toBeNull();
  });

  it("an unknown selector is ignored: only a `+` number can be read then", () => {
    expect(parsePhone("3001234567", "ZZ")).toBeNull();
    expect(parsePhone("3001234567", undefined)).toBeNull();
    expect(parsePhone("+573001234567", "ZZ")?.e164).toBe("+573001234567");
  });

  it("does not throw on what is not a string", () => {
    expect(parsePhone(undefined as unknown as string, "CO")).toBeNull();
    expect(parsePhone(3001234567 as unknown as string, "CO")).toBeNull();
  });
});

describe("countries", () => {
  it("knows the dialling codes of the countries the house might name", () => {
    expect(dialCodeOf("CO")).toBe("57");
    expect(dialCodeOf("MX")).toBe("52");
    expect(dialCodeOf("CR")).toBe("506");
    expect(dialCodeOf("CL")).toBe("56");
    expect(dialCodeOf("US")).toBe("1");
    expect(dialCodeOf("ZZ")).toBeNull();
    expect(dialCodeOf("co")).toBeNull();
    expect(isKnownCountry("CO")).toBe(true);
    expect(isKnownCountry("XX")).toBe(false);
  });
});

describe("phoneHmac", () => {
  const key = Buffer.alloc(32, 7);
  it("is one way, keyed, and the same for the same number", () => {
    const a = phoneHmac(key, "+573001234567");
    expect(a).toHaveLength(32);
    expect(a.equals(phoneHmac(key, "+573001234567"))).toBe(true);
    expect(a.equals(phoneHmac(key, "+573001234568"))).toBe(false);
    expect(a.equals(phoneHmac(Buffer.alloc(32, 8), "+573001234567"))).toBe(false);
    expect(a.toString("hex")).not.toContain("3001234567");
  });

  it("takes only E.164: the one spelling, so one number has one hash", () => {
    for (const bad of ["3001234567", "+57 300 123 4567", "+0573001234567", ""]) expect(() => phoneHmac(key, bad), bad).toThrow();
  });
});
