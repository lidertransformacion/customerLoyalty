import { describe, expect, it } from "vitest";

import { COMANDAS_RULE, gateOf } from "../core/access";

describe("the door of /comandas", () => {
  it("lets in the counter's people at a store: cashier, lead and admin", () => {
    expect(COMANDAS_RULE.home).toBe("/comandas");
    expect([...COMANDAS_RULE.roles].sort()).toEqual(["admin", "cashier", "store_lead"]);
    expect(COMANDAS_RULE.store).toBe(true);
  });

  it("asks in the server's order: password, role, store", () => {
    expect(gateOf(COMANDAS_RULE, { role: "marketing", storeId: null, mustChangePassword: true })).toBe("password");
    expect(gateOf(COMANDAS_RULE, { role: "marketing", storeId: "calle-93", mustChangePassword: false })).toBe("forbidden");
    expect(gateOf(COMANDAS_RULE, { role: "store_lead", storeId: null, mustChangePassword: false })).toBe("store");
    expect(gateOf(COMANDAS_RULE, { role: "cashier", storeId: "calle-93", mustChangePassword: false })).toBe("open");
  });
});
