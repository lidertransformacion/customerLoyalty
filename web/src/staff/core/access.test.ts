import { describe, expect, it } from "vitest";

import { ROUTES, STAFF_ROLES, type RouteDef, type RouteId, type StaffView } from "@/src/contract/api";
import { ERROR_STATUS, type ErrorCode } from "@/src/contract/errors";

import { CLIENT_ERROR_CODES } from "../../core/api";
import { staffCopy, staffErrorText } from "../i18n/es";
import { AREA_RULES, areaOfPath, canEnter, cleanUsername, gateFor, mayCall, storeOf } from "./access";

const STORES = [
  { id: "zona-g", name: "Zona G", city: "Bogotá", pilot: true },
  { id: "calle-93", name: "Calle 93", city: "Bogotá", pilot: true },
];

function staff(over: Partial<StaffView> = {}): StaffView {
  return { id: "s1", username: "ana", name: "Ana Ruiz", role: "cashier", storeId: "zona-g", stores: STORES, mustChangePassword: false, ...over };
}

describe("areas", () => {
  it("tells the staff paths from the member's", () => {
    expect(areaOfPath("/barra")).toBe("barra");
    expect(areaOfPath("/barra/hoy")).toBe("barra");
    expect(areaOfPath("/admin")).toBe("admin");
    expect(areaOfPath("/admin/miembros/abc")).toBe("admin");
    expect(areaOfPath("/")).toBeNull();
    expect(areaOfPath("/home")).toBeNull();
    expect(areaOfPath("/barras")).toBeNull();
    expect(areaOfPath("/administrar")).toBeNull();
  });

  it("opens the counter to cashier, lead and admin, at a store", () => {
    expect([...AREA_RULES.barra.roles].sort()).toEqual(["admin", "cashier", "store_lead"]);
    expect(AREA_RULES.barra.store).toBe(true);
  });

  it("opens the panel to the admin only, without a store", () => {
    expect(AREA_RULES.admin.roles).toEqual(["admin"]);
    expect(AREA_RULES.admin.store).toBe(false);
  });

  it("is never more open than any route of the area in the contract", () => {
    const routes = Object.entries(ROUTES) as [RouteId, RouteDef][];
    for (const role of STAFF_ROLES) {
      if (canEnter("admin", role)) {
        for (const [id, def] of routes) {
          if (def.module === "admin" || def.module === "campaigns") expect(def.roles, id).toContain(role);
        }
      }
      if (canEnter("barra", role)) {
        // every counter role can at least resolve a member, register a purchase and see today
        for (const id of ["counter.resolve", "counter.registerPurchase", "counter.today"] as const) expect(mayCall(id, role), id).toBe(true);
      }
    }
  });
});

describe("gateFor", () => {
  it("asks for the password before anything else", () => {
    expect(gateFor("barra", staff({ mustChangePassword: true }))).toBe("password");
    expect(gateFor("admin", staff({ mustChangePassword: true, role: "cashier" }))).toBe("password");
  });

  it("keeps a cashier and a lead out of the panel", () => {
    expect(gateFor("admin", staff({ role: "cashier" }))).toBe("forbidden");
    expect(gateFor("admin", staff({ role: "store_lead" }))).toBe("forbidden");
    expect(gateFor("admin", staff({ role: "admin", storeId: null }))).toBe("open");
  });

  it("keeps the reserved roles out of both", () => {
    for (const role of ["marketing", "support", "analyst"] as const) {
      expect(gateFor("barra", staff({ role }))).toBe("forbidden");
      expect(gateFor("admin", staff({ role }))).toBe("forbidden");
    }
  });

  it("asks the counter for a store", () => {
    expect(gateFor("barra", staff({ storeId: null }))).toBe("store");
    expect(gateFor("barra", staff({ role: "admin", storeId: null }))).toBe("store");
    expect(gateFor("barra", staff())).toBe("open");
    expect(gateFor("barra", staff({ role: "store_lead" }))).toBe("open");
  });
});

describe("mayCall", () => {
  it("follows the roles of the route", () => {
    expect(mayCall("counter.idSeen", "cashier")).toBe(false);
    expect(mayCall("counter.idSeen", "store_lead")).toBe(true);
    expect(mayCall("counter.voidRedemption", "cashier")).toBe(false);
    expect(mayCall("admin.setFlag", "store_lead")).toBe(false);
    expect(mayCall("admin.setFlag", "admin")).toBe(true);
  });

  it("is false for a route that is not a staff route", () => {
    expect(mayCall("me.get", "admin")).toBe(false);
    expect(mayCall("staff.login", "admin")).toBe(false);
  });
});

describe("storeOf and cleanUsername", () => {
  it("finds the store of the session", () => {
    expect(storeOf(staff())?.name).toBe("Zona G");
    expect(storeOf(staff({ storeId: null }))).toBeNull();
    expect(storeOf(staff({ storeId: "usaquen" }))).toBeNull();
  });

  it("writes the username as the server keeps it", () => {
    expect(cleanUsername("  Ana.Ruiz ")).toBe("ana.ruiz");
  });
});

describe("staff error copy", () => {
  it("has a sentence for every code", () => {
    const codes = [...(Object.keys(ERROR_STATUS) as ErrorCode[]), ...CLIENT_ERROR_CODES];
    for (const code of codes) {
      const text = staffErrorText({ code, fields: {}, retryAfter: null });
      expect(text.length, code).toBeGreaterThan(8);
    }
  });

  it("says why a password was refused and how long to wait", () => {
    expect(staffErrorText({ code: "weak_password", fields: { password: "common" }, retryAfter: null })).toBe(staffCopy.errors.password.common);
    expect(staffErrorText({ code: "weak_password", fields: {}, retryAfter: null })).toBe(staffCopy.errors.byCode.weak_password);
    expect(staffErrorText({ code: "rate_limited", fields: {}, retryAfter: 300 })).toMatch(/unos 5 minutos/);
    expect(staffErrorText({ code: "amount_out_of_range", fields: {}, retryAfter: null })).toBe("El valor debe estar entre $1.000 y $300.000.");
  });

  it("names every role", () => {
    for (const role of STAFF_ROLES) expect(staffCopy.common.roles[role].length).toBeGreaterThan(3);
  });
});
