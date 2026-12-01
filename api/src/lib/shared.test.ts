import { describe, expect, it } from "vitest";

import { RECEIPT_DIGITS, normaliseReceiptRef, parseReceiptRef } from "@/src/data/rules";

import { isApiPath } from "../app";
import { decodeCursor, encodeCursor, pageOf } from "./cursor";
import { createPasswordHasher, passwordProblem } from "./password";
import { cedulaHmac } from "./cedula";
import { assertReceiptIsNotCedula, receiptRaw, requireReceipt, requireReceiptRef } from "./receipt";
import { businessDate, endOfBusinessDate, startOfBusinessDate } from "./time";

describe("receipt reference", () => {
  it("the spellings of one Odoo order are one reference, zero padded to 5-3-4 (0003)", () => {
    for (const typed of ["36725-033-0118", "Orden 36725-033-0118", "orden 36725 033 0118", "36725 - 33 - 118", "  36725-33-118\n"]) {
      expect(normaliseReceiptRef(typed), typed).toBe("367250330118");
      expect(requireReceiptRef(typed), typed).toBe("367250330118");
    }
    // Odoo pads the session with zeros; with or without the padding it is the same order
    expect(normaliseReceiptRef("00367-033-0118")).toBe("003670330118");
    expect(normaliseReceiptRef("367-33-118")).toBe("003670330118");
    expect(parseReceiptRef("Orden 367-33-118")).toEqual({ reference: "003670330118", typedDigits: "36733118" });
  });

  it("anything but the Odoo shape is not a reference: fragments, bare digits, long segments", () => {
    for (const typed of ["0118", "0330118", "033-0118", "1234567", "", "   ", "Orden", "abc", "367250330118", "0367250330118", "00367-0033-00118", "123456-033-0118", "36725.033.0118", "36725-033-0118-1", "00000-000-0000"]) {
      expect(normaliseReceiptRef(typed), typed).toBeNull();
      expect(() => requireReceiptRef(typed), typed).toThrow(expect.objectContaining({ code: "receipt_format_invalid", status: 422, fields: { receiptRef: "invalid" } }));
    }
    expect(normaliseReceiptRef("9".repeat(200))).toBeNull();
    expect(normaliseReceiptRef(undefined as unknown as string)).toBeNull();
  });

  it("what matches the database's own check", () => {
    const sqlCheck = /^[0-9]{12}$/;
    for (const typed of ["36725-033-0118", "00367-033-0118", "1-1-1"]) {
      expect(normaliseReceiptRef(typed)).toMatch(sqlCheck);
      expect(normaliseReceiptRef(typed)).toHaveLength(RECEIPT_DIGITS);
    }
    expect(receiptRaw("  Orden   36725-033-0118 ")).toBe("Orden 36725-033-0118");
    expect(receiptRaw("x".repeat(100))).toHaveLength(64);
  });

  it("a cedula typed as a receipt is told apart, as typed and as padded", () => {
    const key = Buffer.from("test-only-cedula-hmac-bbbbbbbbbbbbbbbbbbbbbbbbb");
    const member = { cedula_hmac: cedulaHmac(key, "1023456781") };
    for (const typed of ["10234-567-81", "00102-345-6781"]) {
      expect(() => assertReceiptIsNotCedula(key, requireReceipt(typed), member), typed).toThrow(expect.objectContaining({ code: "receipt_format_invalid", fields: { receiptRef: "cedula" } }));
    }
    expect(() => assertReceiptIsNotCedula(key, requireReceipt("36725-033-0118"), member)).not.toThrow();
  });
});

describe("page cursors", () => {
  it("round-trip the sort key of the last row and say when there is no next page", () => {
    const cursor = encodeCursor(["2026-11-30T15:00:00.000Z", "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e"]);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor, ["string", "string"])).toEqual(["2026-11-30T15:00:00.000Z", "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e"]);
    expect(decodeCursor(encodeCursor([42]), ["number"])).toEqual([42]);
    expect(decodeCursor(undefined, ["string"])).toBeNull();

    const rows = [{ id: 5 }, { id: 4 }, { id: 3 }];
    const page = pageOf(rows, 2, (row) => [row.id]);
    expect(page.rows).toEqual([{ id: 5 }, { id: 4 }]);
    expect(decodeCursor(page.nextCursor ?? undefined, ["number"])).toEqual([4]);
    expect(pageOf(rows, 3, (row) => [row.id])).toEqual({ rows, nextCursor: null });
    expect(pageOf([], 50, () => [0])).toEqual({ rows: [], nextCursor: null });
  });

  it("a cursor that is not ours is a validation error, never a query", () => {
    const bad = [
      "",
      "not base64 !",
      Buffer.from("{not json").toString("base64url"),
      encodeCursor(["only-one"]),
      encodeCursor([1, 2]),
      encodeCursor(["x".repeat(65), "y"]),
      Buffer.from(JSON.stringify({ a: 1 })).toString("base64url"),
      "A".repeat(201),
    ];
    for (const cursor of bad) {
      expect(() => decodeCursor(cursor, ["string", "string"]), cursor).toThrow(expect.objectContaining({ code: "validation_failed", fields: { "query.cursor": "invalid" } }));
    }
  });
});

describe("the business day of a store", () => {
  it("starts and ends at local midnight", () => {
    // Bogotá is UTC-5 all year
    expect(startOfBusinessDate("2026-11-30").toISOString()).toBe("2026-11-30T05:00:00.000Z");
    expect(endOfBusinessDate("2026-11-30").toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(businessDate(new Date(endOfBusinessDate("2026-11-30").getTime() - 1))).toBe("2026-11-30");
    expect(businessDate(endOfBusinessDate("2026-11-30"))).toBe("2026-12-01");
    expect(endOfBusinessDate("2026-12-31").toISOString()).toBe("2027-01-01T05:00:00.000Z");
  });

  it("follows a zone that changes its clocks", () => {
    // Santiago: UTC-3 in summer, UTC-4 in winter; the day the clocks go back has 25 hours
    expect(startOfBusinessDate("2026-12-01", "America/Santiago").toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(startOfBusinessDate("2026-07-01", "America/Santiago").toISOString()).toBe("2026-07-01T04:00:00.000Z");
    for (const date of ["2026-04-04", "2026-04-05", "2026-09-05", "2026-09-06", "2026-12-01"]) {
      const start = startOfBusinessDate(date, "America/Santiago");
      const end = endOfBusinessDate(date, "America/Santiago");
      expect(businessDate(start, "America/Santiago"), date).toBe(date);
      expect(businessDate(new Date(end.getTime() - 1), "America/Santiago"), date).toBe(date);
      expect(businessDate(end, "America/Santiago"), date).not.toBe(date);
    }
    expect(() => startOfBusinessDate("30/11/2026")).toThrow("Not a business date");
  });
});

describe("a password typed on two keyboards", () => {
  it("is the same password composed or decomposed", async () => {
    const hasher = createPasswordHasher(Buffer.from("test-only-pepper-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    const composed = "café con pan 42"; // é as one code point
    const decomposed = "café con pan 42"; // e + combining acute
    expect(composed).not.toBe(decomposed);
    const stored = await hasher.hash(decomposed);
    expect(await hasher.verify(composed, stored)).toBe(true);
    expect(await hasher.verify(decomposed, stored)).toBe(true);
    expect(await hasher.verify("cafe con pan 42", stored)).toBe(false);
    // and it is judged as it is hashed: eight letters with accents are eight, not sixteen
    expect(passwordProblem("áéíó")).toBe("too_short");
  });
});

describe("what counts as an API path", () => {
  it("whatever the case or the escaping, so nothing under /api ever gets the app shell", () => {
    for (const path of ["/api", "/api/", "/api/v1/config", "/API/v1/nope", "/Api/V1/x", "/api%2Fv1/nope", "/%61pi/v1/x", "/api%2fhealth%2flive"]) {
      expect(isApiPath(path), path).toBe(true);
    }
    for (const path of ["/", "/home", "/barra", "/apiary", "/assets/api.js", "/admin/api", "/%zz"]) {
      expect(isApiPath(path), path).toBe(false);
    }
  });
});
