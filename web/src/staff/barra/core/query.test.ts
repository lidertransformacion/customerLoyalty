import { describe, expect, it } from "vitest";

import { classifyQuery, COUNTER_TOKEN_PATTERN, nameIsSearchable, nameWords } from "./query";

const TOKEN = `LBT1.${"A".repeat(30)}${"7".repeat(30)}`;

describe("classifyQuery", () => {
  it("is empty for nothing or spaces", () => {
    expect(classifyQuery("")).toEqual({ kind: "empty" });
    expect(classifyQuery("   ")).toEqual({ kind: "empty" });
  });

  it("takes a code typed by a USB scanner whole, and says whether it is complete", () => {
    expect(COUNTER_TOKEN_PATTERN.test(TOKEN)).toBe(true);
    expect(classifyQuery(`  ${TOKEN}\n`)).toEqual({ kind: "code", token: TOKEN, whole: true });
    expect(classifyQuery("LBT1.ABC")).toEqual({ kind: "code", token: "LBT1.ABC", whole: false });
    // the card code of a Wallet pass
    const card = `BRJ1.${"A".repeat(16)}.3.${"7".repeat(16)}`;
    expect(classifyQuery(card)).toEqual({ kind: "code", token: card, whole: true });
    expect(classifyQuery("BRJ1.ABC")).toEqual({ kind: "code", token: "BRJ1.ABC", whole: false });
    // lower case is not the code (the QR is upper-case base32); it is a name with signs
    expect(classifyQuery(TOKEN.toLowerCase()).kind).not.toBe("code");
  });

  it("reads a cedula once dots, spaces and dashes are gone", () => {
    expect(classifyQuery("1020304050")).toEqual({ kind: "cedula", cedula: "1020304050" });
    expect(classifyQuery("1.020.304.050")).toEqual({ kind: "cedula", cedula: "1020304050" });
    expect(classifyQuery("1020 304-050")).toEqual({ kind: "cedula", cedula: "1020304050" });
    expect(classifyQuery("79.456.123")).toEqual({ kind: "cedula", cedula: "79456123" });
  });

  it("refuses digits that cannot be a cedula without a round trip", () => {
    expect(classifyQuery("12345")).toEqual({ kind: "invalid", reason: "cedula" });
    expect(classifyQuery("2020304050")).toEqual({ kind: "invalid", reason: "cedula" });
    expect(classifyQuery("11111111")).toEqual({ kind: "invalid", reason: "cedula" });
    expect(classifyQuery("123456789012")).toEqual({ kind: "invalid", reason: "cedula" });
  });

  it("reads an email by its @, lower-cased and trimmed", () => {
    expect(classifyQuery("  Laura.Gomez@Gmail.com ")).toEqual({ kind: "email", email: "laura.gomez@gmail.com" });
    expect(classifyQuery("laura@")).toEqual({ kind: "invalid", reason: "email" });
    expect(classifyQuery("@gmail.com")).toEqual({ kind: "invalid", reason: "email" });
    expect(classifyQuery("laura@gmail")).toEqual({ kind: "invalid", reason: "email" });
  });

  it("reads anything else as a name, spaces collapsed", () => {
    expect(classifyQuery("Laura   Gómez")).toEqual({ kind: "name", name: "Laura Gómez" });
    expect(classifyQuery("María José Peña")).toEqual({ kind: "name", name: "María José Peña" });
    expect(classifyQuery("Ana O'Neill")).toEqual({ kind: "name", name: "Ana O'Neill" });
    expect(classifyQuery("Ana María-Ruiz")).toEqual({ kind: "name", name: "Ana María-Ruiz" });
  });

  it("asks for name and surname when a name is too short", () => {
    expect(classifyQuery("Laura")).toEqual({ kind: "invalid", reason: "name_short" });
    expect(classifyQuery("L Gómez")).toEqual({ kind: "invalid", reason: "name_short" });
    expect(classifyQuery("Al Bo")).toEqual({ kind: "invalid", reason: "name_short" });
  });

  it("never searches a name with digits or signs", () => {
    expect(classifyQuery("Laura 1020")).toEqual({ kind: "invalid", reason: "name_chars" });
    expect(classifyQuery("Laura G%mez")).toEqual({ kind: "invalid", reason: "name_chars" });
    expect(classifyQuery("Laura_Gómez x")).toEqual({ kind: "invalid", reason: "name_chars" });
  });
});

describe("name words", () => {
  it("splits like the server does", () => {
    expect(nameWords("Ana María-Ruiz")).toEqual(["Ana", "María", "Ruiz"]);
    expect(nameWords("  O'Neill  ")).toEqual(["O", "Neill"]);
  });

  it("needs two words of two letters, one of three", () => {
    expect(nameIsSearchable("Li Wei")).toBe(true);
    expect(nameIsSearchable("Li Wu")).toBe(false);
    expect(nameIsSearchable("Ana Gómez")).toBe(true);
    expect(nameIsSearchable("Ana G")).toBe(false);
  });
});
