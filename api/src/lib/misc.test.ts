import { describe, expect, it } from "vitest";

import { AUDIT_ACTIONS, ROUTES, type RouteId } from "@/src/contract/api";
import { ERROR_STATUS, isErrorCode } from "@/src/contract/errors";
import { FLAG_DEFAULTS, FLAG_KEYS } from "@/src/contract/flags";
import {
  MEMBER_DAILY_PURCHASES,
  REWARDS,
  TICKET_MAX_COP,
  canRedeemAt,
  pointsFor,
  pointsForTicket,
  requiredLevelForReward,
  ticketPoints,
} from "@/src/data/rules";

import { assertAuditSafe, looksLikeCedula } from "./audit";
import { CODE_ALPHABET, codesMatch, hashCode, normaliseCode, normaliseInviteCode, randomCode, randomInviteCode } from "./codes";
import { ApiError, apiError, invalidField, isUniqueViolation, toApiError } from "./errors";
import { addDays, addHours, addMinutes, businessDate } from "./time";
import { fieldErrors, oneShapeOf, parseWith, z, zCedulaInput, zIsoDate, zName, zPageQuery, zUuid } from "./validate";

describe("errors", () => {
  it("carry the status the contract fixes for the code", () => {
    for (const code of Object.keys(ERROR_STATUS)) {
      expect(isErrorCode(code)).toBe(true);
      const error = apiError(code as keyof typeof ERROR_STATUS);
      expect(error.status).toBe(ERROR_STATUS[code as keyof typeof ERROR_STATUS]);
      expect(error.message.length).toBeGreaterThan(3);
    }
    expect(isErrorCode("made_up")).toBe(false);
  });

  it("the skeptic's seven codes have the agreed statuses", () => {
    expect(ERROR_STATUS.cedula_taken).toBe(409);
    expect(ERROR_STATUS.receipt_already_registered).toBe(409);
    expect(ERROR_STATUS.self_accrual_blocked).toBe(403);
    expect(ERROR_STATUS.feature_off).toBe(403);
    expect(ERROR_STATUS.maintenance).toBe(503);
    expect(ERROR_STATUS.policy_outdated).toBe(409);
    expect(ERROR_STATUS.token_expired).toBe(410);
    expect(ERROR_STATUS.rate_limited).toBe(429);
  });

  it("serialise to the one envelope", () => {
    expect(apiError("not_found").toBody("req-1")).toEqual({ error: { code: "not_found", message: "Not found.", requestId: "req-1" } });
    expect(apiError("rate_limited", { retryAfter: 2.2 }).toBody()).toEqual({
      error: { code: "rate_limited", message: "Too many attempts. Try again later.", retryAfter: 3 },
    });
    expect(invalidField("amountCop", "out_of_range").toBody().error.fields).toEqual({ amountCop: "out_of_range" });
    expect(apiError("insufficient_cerezas", { details: { missing: 40 } }).toBody().error.details).toEqual({ missing: 40 });
  });

  it("an unknown error becomes 500 internal, and its message does not travel", () => {
    const mapped = toApiError(new Error("password authentication failed for user loyalty"));
    expect(mapped.code).toBe("internal");
    expect(JSON.stringify(mapped.toBody())).not.toContain("loyalty");
  });

  it("database trouble maps to something a client can act on", () => {
    expect(toApiError({ code: "55P03" }).code).toBe("unavailable");
    expect(toApiError({ code: "57014" }).code).toBe("unavailable");
    expect(toApiError({ code: "23505", constraint: "x" }).code).toBe("conflict");
    expect(toApiError({ code: "23P01" }).code).toBe("conflict");
    expect(toApiError({ code: "42601" }).code).toBe("internal");
    const own = apiError("cedula_taken");
    expect(toApiError(own)).toBe(own);
    expect(isUniqueViolation({ code: "23505", constraint: "purchases_receipt_uq" }, "purchases_receipt_uq")).toBe(true);
    expect(isUniqueViolation({ code: "23505", constraint: "other" }, "purchases_receipt_uq")).toBe(false);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
  });
});

describe("validation", () => {
  const schema = z.object({ name: zName, amountCop: z.number().int().min(1000).max(300_000), id: zUuid.optional() }).strict();

  it("returns the parsed value", () => {
    expect(parseWith(schema, { name: "  Laura   Gómez ", amountCop: 50_000 })).toEqual({ name: "Laura Gómez", amountCop: 50_000 });
  });

  it("reports each field once, with a machine word", () => {
    try {
      parseWith(schema, { name: "L", amountCop: 999, id: "nope", extra: true });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("validation_failed");
      expect((error as ApiError).fields).toEqual({ name: "too_short", amountCop: "out_of_range", id: "invalid", extra: "unknown" });
    }
  });

  it("says required for what is missing and prefixes query and params", () => {
    const result = schema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) expect(fieldErrors(result.error)).toEqual({ name: "required", amountCop: "required" });
    try {
      parseWith(zPageQuery, { limit: "5000" }, "query");
      expect.unreachable();
    } catch (error) {
      expect((error as ApiError).fields).toEqual({ "query.limit": "out_of_range" });
    }
    expect(parseWith(zPageQuery, { limit: "20" }, "query")).toEqual({ limit: 20 });
  });

  it("bounds what will be hashed", () => {
    expect(zCedulaInput.safeParse("1".repeat(41)).success).toBe(false);
    expect(zCedulaInput.safeParse("1.032.456.789").success).toBe(true);
  });

  const fieldsOf = (work: () => unknown): Record<string, string> | undefined => {
    try {
      work();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("validation_failed");
      return (error as ApiError).fields;
    }
    return expect.unreachable("it parsed");
  };

  it("a missing enum or literal is `required`, like any other missing field; a wrong one is `invalid`", () => {
    const reversal = z.strictObject({ reason: z.enum(["wrong_amount", "other"]), kind: z.literal("purchase"), items: z.array(z.strictObject({ type: z.enum(["a", "b"]) })) });
    expect(fieldsOf(() => parseWith(reversal, {}))).toEqual({ reason: "required", kind: "required", items: "required" });
    expect(fieldsOf(() => parseWith(reversal, { reason: "porque sí", kind: "refund", items: [{}, { type: "c" }] }))).toEqual({
      reason: "invalid",
      kind: "invalid",
      "items.0.type": "required",
      "items.1.type": "invalid",
    });
  });

  it("names an unknown key only when it looks like a field name: what a sender puts in a key is never said back", () => {
    const fields = fieldsOf(() => parseWith(schema, { name: "Laura Gómez", amountCop: 5000, cerezas: 9, "1032456789": true, "a b": 1, tel3001234567: 1 }));
    expect(fields).toEqual({ cerezas: "unknown", _: "unknown" });
    expect(JSON.stringify(fields)).not.toContain("1032456789");
  });

  it("a date must be one that exists", () => {
    expect(zIsoDate.safeParse("2026-11-30").success).toBe(true);
    expect(zIsoDate.safeParse("2028-02-29").success).toBe(true);
    for (const wrong of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-11-31", "2027-02-29", "26-11-30", "2026-11-30T00:00:00Z", ""]) {
      expect(zIsoDate.safeParse(wrong).success, wrong).toBe(false);
    }
  });

  it("a body with two shapes is judged against the one the keys point at, field by field", () => {
    const byToken = z.strictObject({ token: z.string().min(1) });
    const byCedula = z.strictObject({ cedula: zCedulaInput });
    const either = oneShapeOf<{ token: string } | { cedula: string }>((raw) => ("token" in raw ? byToken : byCedula));
    expect(parseWith(either, { token: "LBT1.x" })).toEqual({ token: "LBT1.x" });
    expect(parseWith(either, { cedula: "1032456789" })).toEqual({ cedula: "1032456789" });
    // never the bare `{ body: "invalid" }` of a union
    expect(fieldsOf(() => parseWith(either, {}))).toEqual({ cedula: "required" });
    expect(fieldsOf(() => parseWith(either, { token: "", cedula: "1032456789" }))).toEqual({ token: "too_short", cedula: "unknown" });
    expect(fieldsOf(() => parseWith(either, "not an object"))).toEqual({ cedula: "required" });
  });
});

describe("codes", () => {
  it("are drawn from an alphabet that survives being read aloud", () => {
    expect(CODE_ALPHABET).not.toMatch(/[01OILU]/);
    const codes = new Set(Array.from({ length: 200 }, () => randomCode()));
    expect(codes.size).toBe(200);
    for (const code of codes) expect(code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{8}$`));
  });

  it("are compared as typed: any case, with or without spaces and dashes", () => {
    expect(normaliseCode(" k7m2-q9xw ")).toBe("K7M2Q9XW");
    const key = Buffer.from("unit-test-code-key-0123456789abcdef0123");
    const stored = hashCode(key, "login_code", "K7M2Q9XW");
    expect(stored).toHaveLength(32);
    expect(codesMatch(stored, hashCode(key, "login_code", "k7m2 q9xw"))).toBe(true);
    expect(codesMatch(stored, hashCode(key, "login_code", "K7M2Q9XV"))).toBe(false);
    // a code of one purpose is not a code of another, even with the same characters
    expect(codesMatch(stored, hashCode(key, "staff_setup", "K7M2Q9XW"))).toBe(false);
    expect(codesMatch(stored, Buffer.alloc(8))).toBe(false);
  });

  it("invite codes fit the column", () => {
    expect(randomInviteCode("AMIGOS")).toMatch(/^AMIGOS-[2-9A-Z]{4}$/);
    expect(normaliseInviteCode("  amigos-93 ")).toBe("AMIGOS-93");
  });
});

describe("audit details", () => {
  it("take references and counts", () => {
    expect(() => assertAuditSafe({ purchaseId: "x", amountCop: 50_000, reason: "duplicate", checks: { originalDocument: true }, cedulaLast4: "6789", cedulaSeen: true })).not.toThrow();
  });

  it("refuse a key that names a personal or secret value, at any depth", () => {
    for (const details of [
      { cedula: "1032456789" },
      { password: "x" },
      { newPassword: "x" },
      { token: "x" },
      { memberToken: "x" },
      { code: "K7M2Q9XW" },
      { setupCode: "x" },
      { email: "a@b.co" },
      { phone: "+573001234567" },
      { before: { contact: { phoneNumber: "x" } } },
    ]) {
      expect(() => assertAuditSafe(details), JSON.stringify(details)).toThrow(/never go in the audit log/);
    }
  });

  it("refuse a value that looks like a cedula, whatever the key is called", () => {
    for (const details of [
      { document: "1032456789" },
      { documentNumber: "1032456789" },
      { subject: "1032456789" },
      { subject: "1.032.456.789" },
      { subject: " 52 345 678 " },
      { note: "se equivocó, la cédula es 1032456789" },
      { reason: "CC 52.345.678 pidió el ajuste" },
      { before: { who: "79456123" } },
    ]) {
      expect(() => assertAuditSafe(details), JSON.stringify(details)).toThrow(/never go in the audit log/);
    }
    // ids, references, counts, dates and ordinary words are not cedulas
    expect(() =>
      assertAuditSafe({
        memberId: "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
        ledgerId: "1048576",
        receiptRef: "367250330118",
        idempotencyKey: "12345678-1234-4123-8123-123456789012",
        policyVersion: "2026.11",
        businessDate: "2026-11-30",
        amountCop: 1032456789,
        reason: "cortesía por la demora del 30 de noviembre, mesa 12",
        note: "valor correcto 42.000, se digitó 420.000",
        flag: "wallet",
      }),
    ).not.toThrow();
    expect(looksLikeCedula("la cédula es 1032456789")).toBe(true);
    expect(looksLikeCedula("pedido 367250330118")).toBe(false);
    expect(looksLikeCedula("COP 42.000")).toBe(false);
  });

  it("every audit action has the shape the database checks", () => {
    for (const action of AUDIT_ACTIONS) expect(action).toMatch(/^[a-z_]+\.[a-z_]+$/);
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
  });
});

describe("time", () => {
  it("a business date is the store's local day, not the server's", () => {
    // 23:30 in Bogotá on the 30th is already the 1st in UTC
    expect(businessDate(new Date("2026-12-01T04:30:00Z"))).toBe("2026-11-30");
    expect(businessDate(new Date("2026-12-01T05:00:00Z"))).toBe("2026-12-01");
    expect(businessDate(new Date("2026-12-01T04:30:00Z"), "America/Santiago")).toBe("2026-12-01");
  });

  it("adds durations without touching the original", () => {
    const start = new Date("2026-11-30T15:00:00Z");
    expect(addMinutes(start, 10).toISOString()).toBe("2026-11-30T15:10:00.000Z");
    expect(addHours(start, 24).toISOString()).toBe("2026-12-01T15:00:00.000Z");
    expect(addDays(start, 90).toISOString()).toBe("2027-02-28T15:00:00.000Z");
    expect(start.toISOString()).toBe("2026-11-30T15:00:00.000Z");
  });
});

describe("shared rules, as the API reads them", () => {
  it("a COP 50.000 ticket earns 50 cerezas, rounded per ticket", () => {
    expect(pointsForTicket({ amountCop: 50_000 })).toBe(50);
    expect(pointsForTicket({ amountCop: 50_999 })).toBe(50);
    expect(pointsForTicket({ amountCop: 999 })).toBe(0);
    expect(ticketPoints({ amountCop: 50_000 })).toEqual({ base: 50, grainBonus: 0, prepaidBonus: 0, total: 50 });
  });

  it("beans double, and paying with the balance doubles the lot", () => {
    expect(ticketPoints({ amountCop: 80_000, grainAmountCop: 60_000 })).toEqual({ base: 80, grainBonus: 60, prepaidBonus: 0, total: 140 });
    expect(pointsForTicket({ amountCop: 20_000, paidWithBalance: true })).toBe(40);
    expect(pointsForTicket({ amountCop: 20_000, grainAmountCop: 99_000 })).toBe(40);
  });

  it("per-ticket rounding never gives less than item by item", () => {
    const items = [
      { price: 8_900, category: "espresso" },
      { price: 7_500, category: "pastry" },
      { price: 62_900, category: "coffee" },
    ];
    const perItem = items.reduce((sum, item) => sum + pointsFor(item.price, item.category), 0);
    const total = items.reduce((sum, item) => sum + item.price, 0);
    const perTicket = pointsForTicket({ amountCop: total, grainAmountCop: 62_900 });
    expect(perTicket).toBeGreaterThanOrEqual(perItem);
    expect(perTicket - perItem).toBeLessThanOrEqual(items.length - 1);
  });

  it("the pilot limits are the ones in the plan", () => {
    expect(TICKET_MAX_COP).toBe(300_000);
    expect(MEMBER_DAILY_PURCHASES).toBe(3);
    // 0016: a phone-only account (level 0) redeems; only a reward above 300 cerezas waits for the cedula to be seen
    expect(canRedeemAt(0)).toBe(true);
    expect(canRedeemAt(1)).toBe(true);
    expect(Object.fromEntries(REWARDS.map((reward) => [reward.id, requiredLevelForReward(reward)]))).toEqual({ welcome: 0, cappuccino: 0, invite: 0, bagPaz: 1 });
  });
});

describe("contract", () => {
  it("every flag has a Monday default", () => {
    expect(Object.keys(FLAG_DEFAULTS).sort()).toEqual([...FLAG_KEYS].sort());
    expect(FLAG_KEYS.filter((key) => FLAG_DEFAULTS[key])).toEqual(["signup_open", "invite_required", "earn_counter", "redeem", "events_capture", "counter_search", "counter_redeem", "profile_details", "push_notifications", "bookings"]);
  });

  it("no two routes share a method and a path, and every staff route names its roles", () => {
    const seen = new Set<string>();
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      const route = ROUTES[id];
      const key = `${route.method} ${route.path}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
      expect(route.path.startsWith("/")).toBe(true);
      if (route.access === "staff") expect((route.roles ?? []).length, id).toBeGreaterThan(0);
      else expect("roles" in route, id).toBe(false);
      if ("store" in route) expect(route.access, id).toBe("staff");
      // a cedula, a code or a token never travels in a URL
      expect(route.path, id).not.toMatch(/cedula|:code|:token/);
    }
  });

  it("only the admin role opens /admin, and reserved roles open nothing but their own session", () => {
    for (const id of Object.keys(ROUTES) as RouteId[]) {
      const route = ROUTES[id];
      if (route.path.startsWith("/admin")) expect("roles" in route && route.roles, id).toEqual(["admin"]);
      if (route.access === "staff" && !id.startsWith("staff.")) {
        for (const reserved of ["marketing", "support", "analyst"]) expect((route.roles as readonly string[]).includes(reserved), id).toBe(false);
      }
    }
  });
});
