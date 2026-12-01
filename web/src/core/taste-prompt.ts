/**
 * When Home offers «Déjanos conocerte», and how often. Two quiet ways in, besides Ajustes:
 *
 * - the banner (a glass card with a photograph in Home's word-from-the-house slot): never on the
 *   member's first visit on this phone; on a day it appears it stays until «Ahora no»; then it
 *   rests three days.
 * - the sheet (a pop-up from the foot of the screen): never in the first session; at most once a
 *   week; never on a day the banner appeared nor the day after, nor on a day another sheet opened (a receipt, the
 *   contact, the profile details, a message of the house).
 *
 * Both stop for good once the member has answered (the server says so), or after three «Ahora no»
 * on this phone, counting both. Nothing here is about the person: it is how often this phone was
 * asked, kept per member on the phone (`state/taste-prompt.ts`) and never sent anywhere.
 *
 * Pure: the day is handed in as `YYYY-MM-DD` (local).
 */

export const BANNER_REST_DAYS = 3;
export const SHEET_REST_DAYS = 7;
export const NOT_NOW_LIMIT = 3;
/** The sheet waits this long after the banner appeared. */
export const SHEET_AFTER_BANNER_DAYS = 2;
/** The first session never sees either. */
export const FIRST_SESSIONS = 1;

export type PromptMemory = {
  memberId: string;
  /** Sessions (page loads that reached Home) of this member on this phone. */
  sessions: number;
  /** The last day the banner appeared, and the day it was closed with «Ahora no». */
  bannerDay: string | null;
  bannerClosedDay: string | null;
  /** The last day the sheet opened. */
  sheetDay: string | null;
  /** «Ahora no», banner and sheet together. */
  notNow: number;
  /** The last day another sheet opened on Home. */
  otherSheetDay: string | null;
};

export function emptyMemory(memberId: string): PromptMemory {
  return { memberId, sessions: 0, bannerDay: null, bannerClosedDay: null, sheetDay: null, notNow: 0, otherSheetDay: null };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayOrNull(value: unknown): string | null {
  return typeof value === "string" && DAY.test(value) ? value : null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 10_000 ? value : 0;
}

/** What storage gave back, if it is this member's and well formed; otherwise a fresh start. */
export function memoryFrom(raw: unknown, memberId: string): PromptMemory {
  if (!raw || typeof raw !== "object") return emptyMemory(memberId);
  const value = raw as Record<string, unknown>;
  if (value.memberId !== memberId) return emptyMemory(memberId);
  return {
    memberId,
    sessions: count(value.sessions),
    bannerDay: dayOrNull(value.bannerDay),
    bannerClosedDay: dayOrNull(value.bannerClosedDay),
    sheetDay: dayOrNull(value.sheetDay),
    notNow: count(value.notNow),
    otherSheetDay: dayOrNull(value.otherSheetDay),
  };
}

/** Whole days from `from` to `to` (both `YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

export type PromptInput = {
  /** `taste_questions` is on. */
  flagOn: boolean;
  /** The member has answers on file. */
  answered: boolean;
  memory: PromptMemory;
  today: string;
};

function stopped(input: PromptInput): boolean {
  return !input.flagOn || input.answered || input.memory.notNow >= NOT_NOW_LIMIT || input.memory.sessions <= FIRST_SESSIONS;
}

/** The banner shows today: it already did and was not closed, or its rest is over (and no sheet opened today). */
export function bannerDue(input: PromptInput): boolean {
  if (stopped(input)) return false;
  const { memory, today } = input;
  if (memory.bannerClosedDay === today) return false;
  if (memory.bannerDay === today) return true;
  if (memory.sheetDay === today) return false;
  return memory.bannerDay === null || daysBetween(memory.bannerDay, today) >= BANNER_REST_DAYS;
}

/** The sheet opens now: a week since the last one, and nothing else asked today (the banner first). */
export function sheetDue(input: PromptInput): boolean {
  if (stopped(input)) return false;
  const { memory, today } = input;
  if (bannerDue(input)) return false;
  if (memory.sheetDay === today || memory.otherSheetDay === today) return false;
  // never the day after the banner either: one way of asking at a time
  if (memory.bannerDay !== null && daysBetween(memory.bannerDay, today) < SHEET_AFTER_BANNER_DAYS) return false;
  return memory.sheetDay === null || daysBetween(memory.sheetDay, today) >= SHEET_REST_DAYS;
}

/* ---------- what happened, as new memories ---------- */

export function sessionStarted(memory: PromptMemory): PromptMemory {
  return { ...memory, sessions: memory.sessions + 1 };
}

export function bannerShown(memory: PromptMemory, today: string): PromptMemory {
  return memory.bannerDay === today ? memory : { ...memory, bannerDay: today };
}

export function sheetShown(memory: PromptMemory, today: string): PromptMemory {
  return { ...memory, sheetDay: today };
}

export function otherSheetShown(memory: PromptMemory, today: string): PromptMemory {
  return memory.otherSheetDay === today ? memory : { ...memory, otherSheetDay: today };
}

export function notNow(memory: PromptMemory, today: string, from: "banner" | "sheet"): PromptMemory {
  return { ...memory, notNow: memory.notNow + 1, ...(from === "banner" ? { bannerClosedDay: today } : {}) };
}
