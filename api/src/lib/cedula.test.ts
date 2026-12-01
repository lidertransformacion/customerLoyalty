import { describe, expect, it } from "vitest";

import { cedulaHmac, cedulaLast4, cedulaParts, maskCedula, normaliseCedula, requireCedula } from "./cedula";
import { ApiError } from "./errors";

const key = Buffer.from("unit-test-cedula-key-0123456789abcdef");

describe("cedula", () => {
  it("keeps only the digits, whatever the separators", () => {
    expect(normaliseCedula("1.032.456.789")).toBe("1032456789");
    expect(normaliseCedula(" 52 345 678 ")).toBe("52345678");
    expect(normaliseCedula("79-456-123")).toBe("79456123");
    expect(normaliseCedula("79,456,123")).toBe("79456123");
  });

  it("drops leading zeros, so 0052345678 and 52345678 are the same person", () => {
    expect(normaliseCedula("0052345678")).toBe("52345678");
  });

  it("accepts 6 to 10 digits and nothing else", () => {
    expect(normaliseCedula("123456")).toBe("123456");
    expect(normaliseCedula("12345")).toBeNull();
    expect(normaliseCedula("12345678901")).toBeNull();
    expect(normaliseCedula("")).toBeNull();
    expect(normaliseCedula("1".repeat(60))).toBeNull();
  });

  it("refuses letters and other documents: numeric cedulas only on Monday", () => {
    expect(normaliseCedula("AB123456")).toBeNull();
    expect(normaliseCedula("12345678-K")).toBeNull();
    expect(normaliseCedula("1032456789; DROP TABLE")).toBeNull();
  });

  it("a ten-digit number is a NUIP and starts with 1", () => {
    expect(normaliseCedula("1032456789")).toBe("1032456789");
    expect(normaliseCedula("2032456789")).toBeNull();
  });

  it("refuses one digit repeated", () => {
    expect(normaliseCedula("11111111")).toBeNull();
    expect(normaliseCedula("000000")).toBeNull();
  });

  it("requireCedula throws validation_failed on the named field", () => {
    expect(requireCedula("52.345.678")).toBe("52345678");
    try {
      requireCedula("abc", "cedulaDelDocumento");
      expect.unreachable();
    } catch (error) {
      expect((error as ApiError).code).toBe("validation_failed");
      expect((error as ApiError).fields).toEqual({ cedulaDelDocumento: "invalid" });
    }
  });

  it("the keyed hash is stable, 32 bytes, and useless without the key", () => {
    const first = cedulaHmac(key, "1032456789");
    expect(first).toHaveLength(32);
    expect(first.equals(cedulaHmac(key, "1032456789"))).toBe(true);
    expect(first.equals(cedulaHmac(key, "1032456780"))).toBe(false);
    expect(first.equals(cedulaHmac(Buffer.from("a-different-key-0123456789abcdef0123"), "1032456789"))).toBe(false);
    expect(first.equals(cedulaHmac(key, "1032456789", "CL"))).toBe(false);
    expect(first.toString("hex")).not.toContain("1032456789");
  });

  it("only hashes normalised digits", () => {
    expect(() => cedulaHmac(key, "1.032.456.789")).toThrow();
  });

  it("gives the two things the database stores", () => {
    const parts = cedulaParts(key, "0.052.345.678");
    expect(parts.last4).toBe("5678");
    expect(parts.hmac.equals(cedulaHmac(key, "52345678"))).toBe(true);
    expect(cedulaLast4("1032456789")).toBe("6789");
  });

  it("is only ever shown masked", () => {
    expect(maskCedula("6789")).toBe("•••• 6789");
    expect(maskCedula(null)).toBe("••••");
  });
});
