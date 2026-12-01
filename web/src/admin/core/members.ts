/**
 * The member list: what the search box means, the filters the sheet holds, and the sort of each
 * column. Pure. The typed text lives only in memory and in the POST body, never in the URL.
 */

import type { MemberListFilters, MemberListSort, RecencyBand, VerificationLevel } from "@/src/contract/api";

/**
 * One box, "Nombre, cédula o correo" (design D 5.2):
 * - only digits once dots, spaces and dashes are gone → the exact cedula;
 * - contains `@` → the exact email;
 * - otherwise words of the name (two characters or more).
 * Null when there is nothing to search yet.
 */
export function classifySearch(text: string): Pick<MemberListFilters, "q" | "cedula" | "email"> | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const digits = trimmed.replace(/[.\s-]/g, "");
  if (/^\d+$/.test(digits)) return digits.length >= 5 ? { cedula: digits } : null;
  if (trimmed.includes("@")) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) ? { email: trimmed.toLowerCase() } : null;
  // A name never carries digits (the API refuses it): "laura 52" is neither a name nor a cedula.
  if (/\d/.test(trimmed)) return null;
  const words = trimmed.replace(/\s+/g, " ");
  return words.replace(/\s/g, "").length >= 2 ? { q: words } : null;
}

/** What kind of search the text is, to tell the admin how it will be read. */
export function searchKind(text: string): "none" | "cedula" | "email" | "name" | "tooShort" | "mixed" {
  const result = classifySearch(text);
  if (!result) {
    const trimmed = text.trim();
    if (trimmed === "") return "none";
    if (/\d/.test(trimmed) && /[^\d.\s-]/.test(trimmed) && !trimmed.includes("@")) return "mixed";
    return "tooShort";
  }
  if (result.cedula) return "cedula";
  if (result.email) return "email";
  return "name";
}

/** The filters of the sheet, as the screen holds them. */
export type MemberFilterState = {
  homeStoreId: string | null;
  verificationLevels: VerificationLevel[];
  statuses: ("active" | "suspended")[];
  activity: RecencyBand[];
  joinedFrom: string;
  joinedTo: string;
  hasContact: boolean | null;
  hasRedeemed: boolean | null;
  minCerezas: string;
  includeTest: boolean;
};

export const EMPTY_FILTERS: MemberFilterState = {
  homeStoreId: null,
  verificationLevels: [],
  statuses: [],
  activity: [],
  joinedFrom: "",
  joinedTo: "",
  hasContact: null,
  hasRedeemed: null,
  minCerezas: "",
  includeTest: false,
};

/** How many filters are on (for the "Filtros · 3" button). */
export function activeFilterCount(state: MemberFilterState): number {
  let n = 0;
  if (state.homeStoreId) n += 1;
  if (state.verificationLevels.length) n += 1;
  if (state.statuses.length) n += 1;
  if (state.activity.length) n += 1;
  if (state.joinedFrom || state.joinedTo) n += 1;
  if (state.hasContact !== null) n += 1;
  if (state.hasRedeemed !== null) n += 1;
  if (parseMinCerezas(state.minCerezas) !== null) n += 1;
  if (state.includeTest) n += 1;
  return n;
}

export function parseMinCerezas(text: string): number | null {
  const digits = text.replace(/[.\s]/g, "");
  if (!/^\d{1,7}$/.test(digits)) return null;
  const n = Number(digits);
  return n > 0 ? n : null;
}

/** The request filters: the search box plus the sheet. Empty fields are left out. */
export function toRequestFilters(search: string, state: MemberFilterState): MemberListFilters {
  const out: MemberListFilters = { ...(classifySearch(search) ?? {}) };
  if (state.homeStoreId) out.homeStoreId = state.homeStoreId;
  if (state.verificationLevels.length) out.verificationLevels = [...state.verificationLevels];
  if (state.statuses.length) out.statuses = [...state.statuses];
  if (state.activity.length) out.activity = [...state.activity];
  if (/^\d{4}-\d{2}-\d{2}$/.test(state.joinedFrom)) out.joinedFrom = state.joinedFrom;
  if (/^\d{4}-\d{2}-\d{2}$/.test(state.joinedTo)) out.joinedTo = state.joinedTo;
  if (out.joinedFrom && out.joinedTo && out.joinedFrom > out.joinedTo) [out.joinedFrom, out.joinedTo] = [out.joinedTo, out.joinedFrom];
  if (state.hasContact !== null) out.hasContact = state.hasContact;
  if (state.hasRedeemed !== null) out.hasRedeemed = state.hasRedeemed;
  const min = parseMinCerezas(state.minCerezas);
  if (min !== null) out.minCerezas = min;
  if (state.includeTest) out.includeTest = true;
  return out;
}

/** Adds or removes one value of a multi-choice filter. */
export function toggleIn<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** The columns that sort, and the sort each one asks for (the API sorts one way per key). */
export const SORT_BY_COLUMN = {
  name: "name_asc",
  cerezas: "cerezas_desc",
  purchases: "purchases_desc",
  amount: "amount_desc",
  lastPurchase: "last_purchase_desc",
  redeemed: "redeemed_desc",
  joined: "created_desc",
} as const satisfies Record<string, MemberListSort>;

export type SortableColumn = keyof typeof SORT_BY_COLUMN;

/**
 * The next sort when a header is pressed. "Inscrito" flips between newest and oldest first;
 * the other columns have one direction. Pressing the column already sorted on goes back to
 * the default (newest first).
 */
export function nextSort(current: MemberListSort, column: SortableColumn): MemberListSort {
  if (column === "joined") return current === "created_desc" ? "created_asc" : "created_desc";
  const wanted = SORT_BY_COLUMN[column];
  return current === wanted ? "created_desc" : wanted;
}

/** Which column a sort belongs to, for the arrow in the header. */
export function columnOfSort(sort: MemberListSort): SortableColumn {
  if (sort === "created_asc" || sort === "created_desc") return "joined";
  const entry = (Object.entries(SORT_BY_COLUMN) as [SortableColumn, MemberListSort][]).find(([, s]) => s === sort);
  return entry ? entry[0] : "joined";
}

/** "Para qué": required, a short sentence (the API also checks it). */
export function exportReasonValid(reason: string): boolean {
  return reason.trim().length >= 5;
}
