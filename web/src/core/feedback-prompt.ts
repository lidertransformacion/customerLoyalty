/**
 * When Home asks «¿Cómo estuvo?» (schema 6). The server says what may be rated
 * (`GET /me/feedback/due`: the newest delivered order or registered purchase of the last 24 hours
 * not yet rated or skipped); this decides whether to ask NOW:
 *
 * - only with the `feedback` switch on and something due;
 * - never stacked with another sheet (a receipt, the counter code, the contact, a message of the
 *   house, «Déjanos conocerte»), and never in the moments right after signing up;
 * - at most once per visit: after it was shown, nothing for `VISIT_HOURS`, whatever is due;
 * - each order or purchase at most once on this phone, answered or not (the server keeps the real
 *   record; this covers a skip that could not reach it).
 *
 * Pure: the instant is handed in. Kept per member on the phone (`state/feedback.ts`), never sent.
 */

import type { FeedbackDue } from "@/src/contract/api";

/** One visit: the sheet rests this long after it was shown. */
export const VISIT_HOURS = 3;
/** How many asked ids the phone remembers. */
const ASKED_MAX = 30;

export type FeedbackMemory = {
  memberId: string;
  /** Orders and purchases already asked about on this phone (newest last). */
  asked: string[];
  /** When the sheet was last shown (epoch ms). */
  shownAt: number | null;
};

export function emptyFeedbackMemory(memberId: string): FeedbackMemory {
  return { memberId, asked: [], shownAt: null };
}

/** What storage gave back, if it is this member's and well formed; otherwise a fresh start. */
export function feedbackMemoryFrom(raw: unknown, memberId: string): FeedbackMemory {
  if (!raw || typeof raw !== "object") return emptyFeedbackMemory(memberId);
  const value = raw as Record<string, unknown>;
  if (value.memberId !== memberId) return emptyFeedbackMemory(memberId);
  const asked = Array.isArray(value.asked) ? value.asked.filter((id): id is string => typeof id === "string" && id.length <= 64).slice(-ASKED_MAX) : [];
  const shownAt = typeof value.shownAt === "number" && Number.isFinite(value.shownAt) ? value.shownAt : null;
  return { memberId, asked, shownAt };
}

export type FeedbackPromptInput = {
  flagOn: boolean;
  due: FeedbackDue | null;
  memory: FeedbackMemory;
  /** Another sheet is open on Home, or about to be. */
  otherSheet: boolean;
  /** The account was created moments ago: the house greets first. */
  justJoined: boolean;
  now: number;
};

export function feedbackDueNow(input: FeedbackPromptInput): boolean {
  if (!input.flagOn || !input.due || input.otherSheet || input.justJoined) return false;
  if (input.memory.asked.includes(input.due.subjectId)) return false;
  if (input.memory.shownAt !== null && input.now - input.memory.shownAt < VISIT_HOURS * 3_600_000) return false;
  return true;
}

/** The sheet opened for this order or purchase. */
export function feedbackShown(memory: FeedbackMemory, subjectId: string, now: number): FeedbackMemory {
  const asked = memory.asked.includes(subjectId) ? memory.asked : [...memory.asked, subjectId].slice(-ASKED_MAX);
  return { ...memory, asked, shownAt: now };
}
