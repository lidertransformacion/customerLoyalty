import { AUDIT_ACTIONS, type AdminAuditQuery, type AuditAction, type AuditRow } from "@/src/contract/api";

import { dayEndIso, dayStartIso } from "./dates";
import { hasIssues, type Checked, type Issues } from "./forms";

/**
 * Auditoría: who did what. Filters by action, person (a staff member), member (by id) and dates.
 * The filters live in the screen's state, never in the URL.
 */

export type AuditFilterField = "memberId" | "from" | "to";

export type AuditFilters = {
  action: AuditAction | null;
  actorId: string | null;
  /** A member's id, pasted from their profile. */
  memberId: string;
  /** `YYYY-MM-DD`, Bogotá. */
  from: string;
  to: string;
};

export const EMPTY_AUDIT_FILTERS: AuditFilters = { action: null, actorId: null, memberId: "", from: "", to: "" };

export const AUDIT_PAGE_SIZE = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function auditQuery(filters: AuditFilters, cursor?: string | null): Checked<AdminAuditQuery, AuditFilterField> {
  const issues: Issues<AuditFilterField> = {};
  const memberId = filters.memberId.trim().toLowerCase();
  if (memberId && !UUID.test(memberId)) issues.memberId = "invalid";
  const from = filters.from ? dayStartIso(filters.from) : null;
  const to = filters.to ? dayEndIso(filters.to) : null;
  if (filters.from && from === null) issues.from = "invalid";
  if (filters.to && to === null) issues.to = "invalid";
  if (from && to && from > to) issues.to = "out_of_range";
  if (hasIssues(issues)) return { ok: false, issues };
  return {
    ok: true,
    value: {
      limit: AUDIT_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
      ...(filters.action ? { action: filters.action } : {}),
      ...(filters.actorId ? { actorId: filters.actorId } : {}),
      ...(memberId ? { targetType: "member", targetId: memberId } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    },
  };
}

/** How many filters are on, for the label of the filters button. */
export function activeFilterCount(filters: AuditFilters): number {
  return [filters.action, filters.actorId, filters.memberId.trim(), filters.from, filters.to].filter(Boolean).length;
}

export type AuditActionGroup = "member" | "counter" | "purchase" | "redemption" | "order" | "staff" | "settings" | "campaign" | "admin";

const PREFIX_GROUP: Record<string, AuditActionGroup> = {
  member: "member",
  // schema 11: a member's identity check
  identity: "member",
  counter: "counter",
  purchase: "purchase",
  redemption: "redemption",
  order: "order",
  staff: "staff",
  invite_code: "settings",
  flag: "settings",
  store: "settings",
  policy: "settings",
  reward: "settings",
  tier: "settings",
  campaign: "campaign",
  admin: "admin",
};

export const AUDIT_GROUP_ORDER: readonly AuditActionGroup[] = ["member", "counter", "purchase", "redemption", "order", "staff", "settings", "campaign", "admin"];

export function actionGroup(action: AuditAction): AuditActionGroup {
  return PREFIX_GROUP[action.split(".")[0] ?? ""] ?? "admin";
}

/** Every action of the contract, grouped for the picker, in the contract's order inside each group. */
export function groupedActions(): { group: AuditActionGroup; actions: AuditAction[] }[] {
  return AUDIT_GROUP_ORDER.map((group) => ({ group, actions: AUDIT_ACTIONS.filter((action) => actionGroup(action) === group) }));
}

/** The words the details of a row are read in: injected so this stays pure and the copy stays in `staff/i18n`. */
export type DetailLabels = {
  /** `memberId` → "Cliente". */
  keys: Readonly<Record<string, string>>;
  /** `wrong_reward` → "Era otro premio", `created_desc` → "Más recientes". */
  values: Readonly<Record<string, string>>;
  yes: string;
  no: string;
  /** A longer list, as how many it holds. */
  count: (n: number) => string;
  /** An ISO instant, as the panel writes a day and a time. */
  when?: (iso: string) => string;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const CODE_WORD = /^[a-z][a-z0-9]*(?:[_.][a-z0-9]+)+$|^[a-z]+(?:[A-Z][a-z0-9]*)+$/;

/**
 * A machine word as plain lower-case words, for a key or a value nobody has named yet:
 * `last_purchase_desc` → "last purchase desc", `sessionsClosed` → "sessions closed". Never raw snake_case.
 */
export function plainWords(word: string): string {
  return word
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.]+/g, " ")
    .trim()
    .toLowerCase();
}

/** The label of a key: the copy's, else the key in plain words with a capital letter. */
export function detailKey(key: string, labels: DetailLabels): string {
  const named = labels.keys[key];
  if (named) return named;
  const words = plainWords(key);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One word of a value: a known code is translated, a field name is named, an id is shortened, a machine word is spelled out. */
function detailWord(text: string, labels: DetailLabels): string {
  const value = labels.values[text] ?? labels.keys[text];
  if (value) return value;
  if (UUID.test(text)) return text.slice(0, 8);
  if (ISO_INSTANT.test(text) && labels.when) return labels.when(text);
  if (CODE_WORD.test(text)) return plainWords(text);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/**
 * The details of a row as short `label · value` pairs, in the panel's words: known keys and codes
 * translated, yes/no for booleans, numbers as they are, an id as its first eight characters, a
 * short list of words as the words, a longer one as how many it holds; empty lists, empty values
 * and anything deeper are left out. The API puts only references and counts there, never a
 * personal value.
 */
export function detailPairs(details: Readonly<Record<string, unknown>>, labels: DetailLabels, max = 6): [string, string][] {
  const pairs: [string, string][] = [];
  // `from` and `to` travel together (a date range, or a status that changed): one pair, in reading order
  const from = details.from;
  const to = details.to;
  const span = typeof from === "string" && typeof to === "string";
  for (const [key, value] of Object.entries(details)) {
    if (pairs.length >= max) break;
    if (span && (key === "from" || key === "to")) {
      if (pairs.some(([label]) => label === labels.keys.period || label === labels.keys.fromTo)) continue;
      const dates = ISO_DAY.test(from) && ISO_DAY.test(to);
      pairs.push([(dates ? labels.keys.period : labels.keys.fromTo) ?? detailKey(key, labels), `${detailWord(from, labels)} → ${detailWord(to, labels)}`]);
      continue;
    }
    const label = detailKey(key, labels);
    if (typeof value === "string") {
      if (value.trim() === "") continue;
      pairs.push([label, detailWord(value, labels)]);
    } else if (typeof value === "number") pairs.push([label, value.toLocaleString("es-CO")]);
    else if (typeof value === "boolean") pairs.push([label, value ? labels.yes : labels.no]);
    else if (Array.isArray(value)) {
      if (value.length === 0) continue;
      const words = value.every((item) => typeof item === "string") && value.length <= 4;
      pairs.push([label, words ? value.map((item) => detailWord(String(item), labels)).join(", ") : labels.count(value.length)]);
    }
  }
  return pairs;
}

/** A short form of an id for a row: the first eight characters. The full id is in the row's title. */
export function shortId(id: string | null): string {
  if (!id) return "";
  return id.length > 12 ? id.slice(0, 8) : id;
}

/** Rows of a new page appended to what is on screen, without repeats (a row can arrive twice when the log grows between pages). */
export function appendRows(current: readonly AuditRow[], next: readonly AuditRow[]): AuditRow[] {
  const seen = new Set(current.map((row) => row.id));
  return [...current, ...next.filter((row) => !seen.has(row.id))];
}
