import { describe, expect, it } from "vitest";

import type { AdminStoreRow, FlagRow, PolicyView } from "@/src/contract/api";
import { FLAG_KEYS } from "@/src/contract/flags";

import { CONFIRMED_FLAGS, groupedKeys, groupFlags, needsConfirmation } from "./flags";
import { checkPolicy, currentPolicy, draftFromPolicy, policyState, sortPolicies } from "./policies";
import { checkNewStore, checkStoreChanges, draftFromStore, EMPTY_STORE_DRAFT, moveStore, slugFromName, sortStores } from "./stores";

const NOW = new Date("2026-11-30T15:00:00.000Z");

describe("flags", () => {
  it("every key of the contract sits in exactly one group", () => {
    const keys = groupedKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual([...FLAG_KEYS].sort());
  });

  it("asks before moving the five switches of the spec, and only those", () => {
    expect([...CONFIRMED_FLAGS].sort()).toEqual(["counter_redeem", "maintenance", "profile_details", "redeem", "signup_open"]);
    expect(needsConfirmation("feedback")).toBe(false);
  });

  it("groups the rows in order and keeps a key it does not know", () => {
    const row = (key: string): FlagRow => ({ key: key as FlagRow["key"], enabled: true, updatedAt: NOW.toISOString(), updatedBy: null });
    const groups = groupFlags([row("redeem"), row("maintenance"), row("brand_new"), row("signup_open")]);
    expect(groups.map((group) => [group.id, group.rows.map((r) => r.key)])).toEqual([
      ["system", ["maintenance"]],
      ["program", ["signup_open", "redeem"]],
      ["later", ["brand_new"]],
    ]);
  });
});

const store = (over: Partial<AdminStoreRow> = {}): AdminStoreRow => ({
  id: "calle-93",
  name: "Calle 93",
  city: "Bogotá",
  pilot: false,
  active: true,
  sortOrder: 20,
  timezone: "America/Bogota",
  odooPosConfigId: null,
  createdAt: NOW.toISOString(),
  ...over,
});

describe("stores", () => {
  it("suggests a slug from the name", () => {
    expect(slugFromName("Usaquén  Plaza!")).toBe("usaquen-plaza");
  });

  it("checks a new store and leaves the order to the API when empty", () => {
    expect(checkNewStore({ ...EMPTY_STORE_DRAFT, id: "chico", name: "Chicó" })).toEqual({ ok: true, value: { id: "chico", name: "Chicó", city: "Bogotá", pilot: false } });
    expect(checkNewStore({ ...EMPTY_STORE_DRAFT, id: "Chicó", name: "", sortOrder: "x" })).toEqual({ ok: false, issues: { id: "invalid", name: "required", sortOrder: "invalid" } });
  });

  it("sends only the changes of an edit", () => {
    const row = store();
    expect(checkStoreChanges(row, draftFromStore(row))).toEqual({ ok: true, value: null });
    expect(checkStoreChanges(row, { ...draftFromStore(row), pilot: true, odooPosConfigId: "7" })).toEqual({ ok: true, value: { pilot: true, odooPosConfigId: 7 } });
    expect(checkStoreChanges(store({ odooPosConfigId: 7 }), { ...draftFromStore(store({ odooPosConfigId: 7 })), odooPosConfigId: "" })).toEqual({ ok: true, value: { odooPosConfigId: null } });
  });

  it("sorts active first, then by order and swaps neighbours to move one", () => {
    const rows = [store({ id: "b", sortOrder: 20 }), store({ id: "a", sortOrder: 10 }), store({ id: "z", sortOrder: 5, active: false }), store({ id: "c", sortOrder: 30 })];
    expect(sortStores(rows).map((r) => r.id)).toEqual(["a", "b", "c", "z"]);
    expect(moveStore(rows, "b", -1)).toEqual([
      { id: "b", sortOrder: 10 },
      { id: "a", sortOrder: 20 },
    ]);
    expect(moveStore(rows, "a", -1)).toBeNull();
    expect(moveStore(rows, "c", 1)).toBeNull();
    expect(moveStore([store({ id: "a", sortOrder: 10 }), store({ id: "b", sortOrder: 10, name: "Zeta" })], "b", -1)).toEqual([{ id: "b", sortOrder: 9 }]);
  });
});

const policy = (version: string, effectiveFrom: string): PolicyView => ({
  version,
  dataPolicyUrl: "https://libertario.co/datos",
  termsUrl: "https://libertario.co/terminos",
  effectiveFrom,
});

describe("policies", () => {
  const items = [policy("2026-11-01", "2026-11-01T05:00:00.000Z"), policy("2026-12-15", "2026-12-15T05:00:00.000Z"), policy("2026-11-20", "2026-11-20T05:00:00.000Z")];

  it("the one in force is the newest whose date arrived; a later one is scheduled", () => {
    expect(currentPolicy(items, NOW)?.version).toBe("2026-11-20");
    expect(policyState(items[1]!, items, NOW)).toBe("scheduled");
    expect(policyState(items[0]!, items, NOW)).toBe("past");
    expect(sortPolicies(items).map((p) => p.version)).toEqual(["2026-12-15", "2026-11-20", "2026-11-01"]);
  });

  it("starts a new version from the links in force", () => {
    expect(draftFromPolicy(items[0]!)).toEqual({ version: "", dataPolicyUrl: "https://libertario.co/datos", termsUrl: "https://libertario.co/terminos", effectiveFrom: "" });
  });

  it("refuses a repeated version, a link that is not https and a date in the past", () => {
    const result = checkPolicy({ version: "2026-11-20", dataPolicyUrl: "http://libertario.co/datos", termsUrl: "", effectiveFrom: "2026-11-01T08:00" }, items, NOW);
    expect(result).toEqual({ ok: false, issues: { version: "taken", dataPolicyUrl: "invalid", termsUrl: "required", effectiveFrom: "out_of_range" } });
  });

  it("publishes now when no date is given, or at the Bogotá hour typed", () => {
    expect(checkPolicy({ ...draftFromPolicy(items[0]!), version: "2026-12-01" }, items, NOW)).toEqual({
      ok: true,
      value: { version: "2026-12-01", dataPolicyUrl: "https://libertario.co/datos", termsUrl: "https://libertario.co/terminos" },
    });
    const later = checkPolicy({ ...draftFromPolicy(items[0]!), version: "v2", effectiveFrom: "2026-12-01T00:00" }, items, NOW);
    expect(later.ok && later.value.effectiveFrom).toBe("2026-12-01T05:00:00.000Z");
  });
});
