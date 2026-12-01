import { ENFORCED_STAFF_ROLES, type AdminStaffRow, type CreateStaffRequest, type EnforcedStaffRole, type UpdateStaffRequest } from "@/src/contract/api";

import { cleanLine, hasIssues, type Checked, type Issues } from "./forms";

/**
 * Equipo: the form that creates or edits a cashier, a lead or an admin, and how a row reads.
 *
 * The rules mirror the API's (`api/src/modules/admin/staff.ts`) so the form refuses before it
 * sends; the API judges again.
 */

export type StaffField = "username" | "name" | "role" | "storeIds" | "cedula";

export const STAFF_FIELD_PATHS: Readonly<Record<StaffField, readonly string[]>> = {
  username: ["username"],
  name: ["name"],
  role: ["role"],
  storeIds: ["storeIds"],
  cedula: ["cedula"],
};

export type StaffDraft = {
  username: string;
  name: string;
  role: EnforcedStaffRole | null;
  storeIds: string[];
  /** Their own cedula, typed. Empty on an edit means "leave it as it is". */
  cedula: string;
};

export const EMPTY_STAFF_DRAFT: StaffDraft = { username: "", name: "", role: null, storeIds: [], cedula: "" };

/** The roles that open a route today, in the order the form offers them. */
export const STAFF_ROLE_CHOICES: readonly EnforcedStaffRole[] = ["cashier", "store_lead", "admin"];

export function isEnforcedRole(role: string): role is EnforcedStaffRole {
  return (ENFORCED_STAFF_ROLES as readonly string[]).includes(role);
}

export function draftFromStaff(row: AdminStaffRow): StaffDraft {
  return {
    username: row.username,
    name: row.name,
    role: isEnforcedRole(row.role) ? row.role : null,
    storeIds: [...row.storeIds],
    cedula: "",
  };
}

/** A cashier and a lead handle members' cerezas at the till, so their own cedula must be on file. */
export function roleNeedsCedula(role: EnforcedStaffRole | null): boolean {
  return role === "cashier" || role === "store_lead";
}

/** An admin works at no store in particular; everyone else at one at least. */
export function roleNeedsStores(role: EnforcedStaffRole | null): boolean {
  return role === "cashier" || role === "store_lead";
}

/** 3 to 32 of `a-z 0-9 . _ -`, starting with a letter or digit. Typed capitals are lowered, as the API does. */
export function normaliseUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function isUsername(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(normaliseUsername(value));
}

/**
 * The same judgement as the API's `normaliseCedula`: digits without separators or leading zeros,
 * 6 to 10 of them, a 10-digit number starts with 1, and not one digit repeated. Null when it
 * cannot be a cedula. The digits never leave the form except in the request body.
 */
export function normaliseCedula(input: string): string | null {
  if (input.length > 40) return null;
  const compact = input.replace(/[\s.,\-'’]/g, "");
  if (!/^\d+$/.test(compact)) return null;
  const digits = compact.replace(/^0+/, "");
  if (digits.length < 6 || digits.length > 10) return null;
  if (digits.length === 10 && !digits.startsWith("1")) return null;
  if (/^(\d)\1+$/.test(digits)) return null;
  return digits;
}

function checkCommon(draft: StaffDraft, cedulaRequired: boolean): Issues<StaffField> {
  const issues: Issues<StaffField> = {};
  const name = cleanLine(draft.name);
  if (name.length === 0) issues.name = "required";
  else if (name.length < 2) issues.name = "invalid";
  else if (name.length > 80) issues.name = "too_long";
  if (draft.role === null) issues.role = "required";
  if (roleNeedsStores(draft.role) && draft.storeIds.length === 0) issues.storeIds = "required";
  const cedula = draft.cedula.trim();
  if (cedula.length === 0) {
    if (cedulaRequired) issues.cedula = "required";
  } else if (normaliseCedula(cedula) === null) {
    issues.cedula = "invalid";
  }
  return issues;
}

/** A new person. The cedula is required for a cashier and a lead. */
export function checkNewStaff(draft: StaffDraft): Checked<CreateStaffRequest, StaffField> {
  const issues = checkCommon(draft, roleNeedsCedula(draft.role));
  const username = normaliseUsername(draft.username);
  if (username.length === 0) issues.username = "required";
  else if (!isUsername(username)) issues.username = "invalid";
  if (hasIssues(issues) || draft.role === null) return { ok: false, issues };
  const cedula = draft.cedula.trim();
  return {
    ok: true,
    value: {
      username,
      name: cleanLine(draft.name),
      role: draft.role,
      storeIds: roleNeedsStores(draft.role) ? [...new Set(draft.storeIds)] : [],
      ...(cedula ? { cedula: normaliseCedula(cedula) ?? cedula } : {}),
    },
  };
}

/**
 * When an edit must carry a cedula: a cashier or lead whose record is known to have none.
 * `hasCedula` unknown (an older API) never blocks the form.
 */
export function editNeedsCedula(row: AdminStaffRow, draft: StaffDraft): boolean {
  return roleNeedsCedula(draft.role) && row.hasCedula === false;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((value) => right.has(value));
}

/**
 * The changes of an edit, only the fields that moved. `value: null` when nothing changed.
 * Changing the role always sends the stores too, because the API judges them for the new role.
 */
export function checkStaffChanges(row: AdminStaffRow, draft: StaffDraft): Checked<UpdateStaffRequest | null, StaffField> {
  const issues = checkCommon(draft, editNeedsCedula(row, draft));
  if (hasIssues(issues) || draft.role === null) return { ok: false, issues };
  const changes: UpdateStaffRequest = {};
  const name = cleanLine(draft.name);
  if (name !== row.name) changes.name = name;
  const stores = roleNeedsStores(draft.role) ? [...new Set(draft.storeIds)] : [];
  if (draft.role !== row.role) {
    changes.role = draft.role;
    changes.storeIds = stores;
  } else if (!sameSet(stores, row.storeIds)) {
    changes.storeIds = stores;
  }
  const cedula = draft.cedula.trim();
  if (cedula) changes.cedula = normaliseCedula(cedula) ?? cedula;
  return { ok: true, value: Object.keys(changes).length > 0 ? changes : null };
}

/**
 * Where a person stands:
 * - `inactive`: switched off, every session closed;
 * - `no_access`: no password and no live setup code, so they need a new code to get in;
 * - `pending`: has a live setup code (or must change the one they were given) and has not set their own yet;
 * - `active`: signs in with their own password.
 */
export type StaffState = "inactive" | "no_access" | "pending" | "active";

export function staffState(row: AdminStaffRow): StaffState {
  if (!row.active) return "inactive";
  if (!row.hasPassword) return "no_access";
  if (row.mustChangePassword) return "pending";
  return "active";
}

/** A cashier or lead, still working, whose own cedula is known to be missing. */
export function missingCedula(row: AdminStaffRow): boolean {
  return row.active && isEnforcedRole(row.role) && roleNeedsCedula(row.role) && row.hasCedula === false;
}

const ROLE_ORDER: Record<string, number> = { admin: 0, store_lead: 1, cashier: 2 };

/** Active people first, then admins, leads and cashiers, then by name. */
export function sortStaff(rows: readonly AdminStaffRow[]): AdminStaffRow[] {
  return [...rows].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    const role = (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9);
    if (role !== 0) return role;
    return a.name.localeCompare(b.name, "es");
  });
}

/** The code as it is read aloud or typed: groups of four. The code itself is not changed. */
export function groupCode(code: string): string {
  const compact = code.replace(/\s+/g, "");
  if (compact.length <= 6 || /[^A-Za-z0-9]/.test(compact)) return code;
  return compact.replace(/(.{4})(?=.)/g, "$1 ");
}
