import type { AdminStoreRow, CreateStoreRequest, UpdateStoreRequest } from "@/src/contract/api";

import { cleanLine, hasIssues, type Checked, type Issues } from "./forms";

/**
 * Sedes: the houses. Pilot (purchases can be registered there), active, and the order they are
 * listed in everywhere.
 */

export type StoreField = "id" | "name" | "city" | "sortOrder" | "odooPosConfigId";

export const STORE_FIELD_PATHS: Readonly<Record<StoreField, readonly string[]>> = {
  id: ["id"],
  name: ["name"],
  city: ["city"],
  sortOrder: ["sortOrder"],
  odooPosConfigId: ["odooPosConfigId"],
};

export type StoreDraft = {
  id: string;
  name: string;
  city: string;
  pilot: boolean;
  /** Empty on a new store: after the last one. */
  sortOrder: string;
  /** The Odoo till (`pos.config` id), when it is known. */
  odooPosConfigId: string;
};

export const EMPTY_STORE_DRAFT: StoreDraft = { id: "", name: "", city: "Bogotá", pilot: false, sortOrder: "", odooPosConfigId: "" };

export function draftFromStore(row: AdminStoreRow): StoreDraft {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    pilot: row.pilot,
    sortOrder: String(row.sortOrder),
    odooPosConfigId: row.odooPosConfigId === null ? "" : String(row.odooPosConfigId),
  };
}

/** `Calle 93` → `calle-93`: lower case, no accents, dashes. A suggestion; the admin can change it. */
export function slugFromName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

export function isStoreId(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,39}$/.test(value);
}

function parseInteger(value: string): number | null {
  const text = value.trim();
  if (!/^-?\d{1,9}$/.test(text)) return null;
  return Number(text);
}

function checkShared(draft: StoreDraft): { issues: Issues<StoreField>; name: string; city: string; sortOrder: number | null; odoo: number | null } {
  const issues: Issues<StoreField> = {};
  const name = cleanLine(draft.name);
  const city = cleanLine(draft.city);
  if (!name) issues.name = "required";
  else if (name.length > 80) issues.name = "too_long";
  if (!city) issues.city = "required";
  else if (city.length > 80) issues.city = "too_long";
  let sortOrder: number | null = null;
  if (draft.sortOrder.trim()) {
    sortOrder = parseInteger(draft.sortOrder);
    if (sortOrder === null) issues.sortOrder = "invalid";
    else if (Math.abs(sortOrder) > 100_000) issues.sortOrder = "out_of_range";
  }
  let odoo: number | null = null;
  if (draft.odooPosConfigId.trim()) {
    odoo = parseInteger(draft.odooPosConfigId);
    if (odoo === null || odoo < 1) issues.odooPosConfigId = "invalid";
  }
  return { issues, name, city, sortOrder, odoo };
}

export function checkNewStore(draft: StoreDraft): Checked<CreateStoreRequest, StoreField> {
  const { issues, name, city, sortOrder, odoo } = checkShared(draft);
  const id = draft.id.trim();
  if (!id) issues.id = "required";
  else if (!isStoreId(id)) issues.id = "invalid";
  if (hasIssues(issues)) return { ok: false, issues };
  return {
    ok: true,
    value: {
      id,
      name,
      city,
      pilot: draft.pilot,
      ...(sortOrder !== null ? { sortOrder } : {}),
      ...(odoo !== null ? { odooPosConfigId: odoo } : {}),
    },
  };
}

/** The slug and the time zone never change after creation. */
export function checkStoreChanges(row: AdminStoreRow, draft: StoreDraft): Checked<UpdateStoreRequest | null, StoreField> {
  const { issues, name, city, sortOrder, odoo } = checkShared(draft);
  if (draft.sortOrder.trim() === "") issues.sortOrder = "required";
  if (hasIssues(issues)) return { ok: false, issues };
  const changes: UpdateStoreRequest = {};
  if (name !== row.name) changes.name = name;
  if (city !== row.city) changes.city = city;
  if (draft.pilot !== row.pilot) changes.pilot = draft.pilot;
  if (sortOrder !== null && sortOrder !== row.sortOrder) changes.sortOrder = sortOrder;
  if (odoo !== row.odooPosConfigId) changes.odooPosConfigId = odoo;
  return { ok: true, value: Object.keys(changes).length > 0 ? changes : null };
}

/** Active first, then by `sortOrder`, then by name: the order of every list. */
export function sortStores(rows: readonly AdminStoreRow[]): AdminStoreRow[] {
  return [...rows].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name, "es");
  });
}

/**
 * Moving one store up or down the list: it swaps its `sortOrder` with its neighbour's. Returns the
 * two updates to send, or null at either end. When both share a number, the moved one goes one
 * past its neighbour instead.
 */
export function moveStore(rows: readonly AdminStoreRow[], id: string, direction: -1 | 1): { id: string; sortOrder: number }[] | null {
  const ordered = sortStores(rows).filter((row) => row.active);
  const index = ordered.findIndex((row) => row.id === id);
  const other = ordered[index + direction];
  const self = ordered[index];
  if (index < 0 || !other || !self) return null;
  if (self.sortOrder === other.sortOrder) return [{ id: self.id, sortOrder: other.sortOrder + direction }];
  return [
    { id: self.id, sortOrder: other.sortOrder },
    { id: other.id, sortOrder: self.sortOrder },
  ];
}
