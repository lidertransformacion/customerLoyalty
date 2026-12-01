import { describe, expect, it } from "vitest";

import type { AdminStaffRow } from "@/src/contract/api";

import {
  checkNewStaff,
  checkStaffChanges,
  draftFromStaff,
  EMPTY_STAFF_DRAFT,
  groupCode,
  missingCedula,
  normaliseCedula,
  sortStaff,
  staffState,
  type StaffDraft,
} from "./staff";

const row = (over: Partial<AdminStaffRow> = {}): AdminStaffRow => ({
  id: "11111111-1111-4111-8111-111111111111",
  username: "camila",
  name: "Camila Ruiz",
  role: "cashier",
  storeIds: ["calle-93"],
  active: true,
  mustChangePassword: false,
  hasPassword: true,
  lastLoginAt: null,
  createdAt: "2026-11-01T15:00:00.000Z",
  ...over,
});

const draft = (over: Partial<StaffDraft> = {}): StaffDraft => ({
  ...EMPTY_STAFF_DRAFT,
  username: "Camila.R",
  name: "  Camila   Ruiz ",
  role: "cashier",
  storeIds: ["calle-93"],
  cedula: "1.020.345.678",
  ...over,
});

describe("normaliseCedula", () => {
  it("keeps the digits and drops separators and leading zeros", () => {
    expect(normaliseCedula("1.020.345.678")).toBe("1020345678");
    expect(normaliseCedula(" 0052 345 678 ")).toBe("52345678");
  });
  it("refuses what cannot be a cedula", () => {
    expect(normaliseCedula("12345")).toBeNull();
    expect(normaliseCedula("2020345678")).toBeNull();
    expect(normaliseCedula("11111111")).toBeNull();
    expect(normaliseCedula("52A45678")).toBeNull();
  });
});

describe("checkNewStaff", () => {
  it("builds the request with a lower-case username, a clean name and the cedula's digits", () => {
    const result = checkNewStaff(draft());
    expect(result).toEqual({ ok: true, value: { username: "camila.r", name: "Camila Ruiz", role: "cashier", storeIds: ["calle-93"], cedula: "1020345678" } });
  });

  it("requires the cedula for a cashier and for a lead, not for an admin", () => {
    expect(checkNewStaff(draft({ cedula: "" }))).toEqual({ ok: false, issues: { cedula: "required" } });
    expect(checkNewStaff(draft({ role: "store_lead", cedula: "" }))).toEqual({ ok: false, issues: { cedula: "required" } });
    const admin = checkNewStaff(draft({ role: "admin", cedula: "", storeIds: ["calle-93"] }));
    expect(admin.ok && admin.value).toEqual({ username: "camila.r", name: "Camila Ruiz", role: "admin", storeIds: [] });
  });

  it("refuses a bad cedula even for an admin", () => {
    expect(checkNewStaff(draft({ role: "admin", cedula: "123" }))).toEqual({ ok: false, issues: { cedula: "invalid" } });
  });

  it("asks for a role, a store and a valid username", () => {
    const result = checkNewStaff(draft({ username: "a", role: null, storeIds: [] }));
    expect(result).toEqual({ ok: false, issues: { username: "invalid", role: "required" } });
    expect(checkNewStaff(draft({ storeIds: [] }))).toEqual({ ok: false, issues: { storeIds: "required" } });
    expect(checkNewStaff(draft({ username: "  " }))).toEqual({ ok: false, issues: { username: "required" } });
  });
});

describe("checkStaffChanges", () => {
  it("sends only what moved, and nothing when nothing moved", () => {
    const current = row({ hasCedula: true });
    expect(checkStaffChanges(current, draftFromStaff(current))).toEqual({ ok: true, value: null });
    expect(checkStaffChanges(current, { ...draftFromStaff(current), name: "Camila Ruiz Gómez" })).toEqual({ ok: true, value: { name: "Camila Ruiz Gómez" } });
  });

  it("sends the stores with a new role, empty for an admin", () => {
    const current = row({ hasCedula: true });
    expect(checkStaffChanges(current, { ...draftFromStaff(current), role: "admin" })).toEqual({ ok: true, value: { role: "admin", storeIds: [] } });
  });

  it("requires a cedula on an edit only when the record is known to have none", () => {
    const missing = row({ hasCedula: false });
    expect(checkStaffChanges(missing, draftFromStaff(missing))).toEqual({ ok: false, issues: { cedula: "required" } });
    const unknown = row();
    expect(checkStaffChanges(unknown, draftFromStaff(unknown))).toEqual({ ok: true, value: null });
    expect(checkStaffChanges(missing, { ...draftFromStaff(missing), cedula: "52.345.678" })).toEqual({ ok: true, value: { cedula: "52345678" } });
  });

  it("ignores the order of the stores", () => {
    const current = row({ storeIds: ["a1", "b2"], hasCedula: true });
    expect(checkStaffChanges(current, { ...draftFromStaff(current), storeIds: ["b2", "a1"] })).toEqual({ ok: true, value: null });
  });
});

describe("how a row reads", () => {
  it("names the state", () => {
    expect(staffState(row({ active: false }))).toBe("inactive");
    expect(staffState(row({ hasPassword: false }))).toBe("no_access");
    expect(staffState(row({ mustChangePassword: true }))).toBe("pending");
    expect(staffState(row())).toBe("active");
  });

  it("flags a working cashier without a cedula, not an admin or an unknown", () => {
    expect(missingCedula(row({ hasCedula: false }))).toBe(true);
    expect(missingCedula(row({ hasCedula: false, active: false }))).toBe(false);
    expect(missingCedula(row({ role: "admin", hasCedula: false }))).toBe(false);
    expect(missingCedula(row())).toBe(false);
  });

  it("sorts active first, then admins, leads, cashiers, then by name", () => {
    const sorted = sortStaff([
      row({ id: "1", name: "Zoe", role: "cashier" }),
      row({ id: "2", name: "Ana", role: "cashier", active: false }),
      row({ id: "3", name: "Luis", role: "admin" }),
      row({ id: "4", name: "Ángela", role: "cashier" }),
      row({ id: "5", name: "Mario", role: "store_lead" }),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["3", "5", "4", "1", "2"]);
  });

  it("groups a setup code in fours for reading aloud", () => {
    expect(groupCode("ABCD2345")).toBe("ABCD 2345");
    expect(groupCode("AB12")).toBe("AB12");
  });
});
