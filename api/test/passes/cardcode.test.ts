import { describe, expect, it } from "vitest";

import { CARD_CODE_PREFIX } from "@/src/contract/api";

import { createCardCodes, isCardCode, isSerial, newSerial } from "../../src/passes/cardcode";

/** The card code (`BRJ1.`): signed, static, revocable by its version; and the Apple pass token. */

const key = Buffer.from("test-only-wallet-card-code-ddddddddddddddddddd");
const codes = createCardCodes(key);

describe("the card code", () => {
  it("is BRJ1.<serial>.<version>.<mac>, in the QR alphanumeric set, with no member id inside", () => {
    const serial = newSerial();
    expect(isSerial(serial)).toBe(true);
    const code = codes.issue(serial, 1);
    expect(code.startsWith(CARD_CODE_PREFIX)).toBe(true);
    expect(code).toMatch(/^BRJ1\.[A-Z2-7]{16}\.1\.[A-Z2-7]{16}$/);
    expect(code).toMatch(/^[0-9A-Z $%*+\-./:]+$/);
    expect(codes.read(code)).toEqual({ serial, version: 1 });
  });

  it("reads the same code typed in lower case or with spaces around (a keyboard-wedge scanner)", () => {
    const serial = newSerial();
    const code = codes.issue(serial, 7);
    expect(codes.read(`  ${code.toLowerCase()}\n`)).toEqual({ serial, version: 7 });
    expect(isCardCode(` ${code.toLowerCase()}`)).toBe(true);
    expect(isCardCode("LBT1.ABC")).toBe(false);
  });

  it("refuses an altered serial, version or mac, and a code signed with another key", () => {
    const serial = newSerial();
    const code = codes.issue(serial, 2);
    const [prefix, s, v, mac] = code.split(".") as [string, string, string, string];
    const other = newSerial();
    expect(codes.read([prefix, other, v, mac].join("."))).toBeNull();
    expect(codes.read([prefix, s, "3", mac].join("."))).toBeNull();
    expect(codes.read([prefix, s, v, `${mac.slice(0, -1)}${mac.endsWith("A") ? "B" : "A"}`].join("."))).toBeNull();
    expect(createCardCodes(Buffer.from("test-only-another-key-eeeeeeeeeeeeeeeeeeeeeee")).read(code)).toBeNull();
    for (const junk of ["", "BRJ1.", `${code}.X`, `${code}A`, "BRJ1.ABCDEFGHIJKLMNOP.0.ABCDEFGHIJKLMNOP", `BRJ1.${s}.01.${mac}`, "x".repeat(500)]) {
      expect(codes.read(junk), junk.slice(0, 40)).toBeNull();
    }
  });

  it("a new version is a new code: the old one still reads as version 1, which the counter compares with the card", () => {
    const serial = newSerial();
    const first = codes.issue(serial, 1);
    const second = codes.issue(serial, 2);
    expect(second).not.toBe(first);
    expect(codes.read(first)?.version).toBe(1);
    expect(codes.read(second)?.version).toBe(2);
  });

  it("derives a 32-character Apple token per serial, checked in constant time", () => {
    const serial = newSerial();
    const token = codes.appleAuthToken(serial);
    expect(token).toMatch(/^[A-Z2-7]{32}$/);
    expect(codes.appleAuthToken(serial)).toBe(token);
    expect(codes.appleAuthToken(newSerial())).not.toBe(token);
    expect(codes.appleTokenMatches(serial, token)).toBe(true);
    expect(codes.appleTokenMatches(serial, token.toLowerCase())).toBe(false);
    expect(codes.appleTokenMatches(serial, "")).toBe(false);
    expect(codes.appleTokenMatches("not-a-serial", token)).toBe(false);
  });

  it("refuses a short secret", () => {
    expect(() => createCardCodes(Buffer.from("short"))).toThrow();
  });
});
