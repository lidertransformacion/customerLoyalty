import type { HomePick, TasteAnswerView } from "@/src/contract/api";
import type { Flags } from "@/src/contract/flags";
import { AI_PICKS_MAX, AI_PROFILE_FRESH_DAYS, AI_REASON_MAX_LENGTH } from "@/src/data/rules";
import { daySlot, rankTastePicks, TASTE_ITEMS, type DaySlot } from "@/src/data/taste";

import type { Queryable } from "../db/tx";
import { BUSINESS_TZ } from "../lib/time";

/**
 * The picks of Home, in one place (`GET /me/home` reads them from here and nowhere else).
 *
 * 1. Schema 6: a stored AI profile (`member_ai_profiles`, written by `src/ai/`), when
 *    `ai_recommendations` is on, the member granted `personalisation`, and the profile is fresh
 *    (`AI_PROFILE_FRESH_DAYS`). Its picks are read back through the same checks they were written
 *    with (only ids of `TASTE_ITEMS`, a reason that fits, no repeats): `source: "ai"`, the Spanish
 *    reason in `note`. The quiz is not needed for these: the profile reads what the member does.
 * 2. Otherwise the rules engine (`rankTastePicks`, `src/data/taste.ts`): the member's own taste
 *    answers and the hour in Bogotá, each pick with its reason and `source: "rules"`, when
 *    `taste_questions` is on, the member granted `personalisation` and has answers.
 *
 * No consent means no personal picks at all, whoever ranks them.
 */

/** How many picks Home carries. */
export const HOME_PICKS = 8;

/** The part of the day in the house's time zone. */
export function businessSlot(now: Date): DaySlot {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TZ, hour: "numeric", hourCycle: "h23" }).format(now));
  return daySlot(hour);
}

export type PicksInput = {
  memberId: string;
  answers: readonly TasteAnswerView[];
  /** The `personalisation` consent in force. */
  consent: boolean;
  flags: Pick<Flags, "taste_questions" | "ai_recommendations">;
  now: Date;
  /** Where the stored AI profile is read from. Without it, the rules alone answer. */
  db?: Queryable;
};

export type PicksResult = { picks: HomePick[]; personalised: boolean };

const KNOWN: ReadonlySet<string> = new Set(TASTE_ITEMS.map((item) => item.id));

/** A stored list read back: valid entries only, in order, no repeats. Pure. */
export function aiPicksFrom(stored: unknown): HomePick[] {
  if (!Array.isArray(stored)) return [];
  const seen = new Set<string>();
  const picks: HomePick[] = [];
  for (const entry of stored) {
    if (!entry || typeof entry !== "object") continue;
    const { itemId, note } = entry as { itemId?: unknown; note?: unknown };
    if (typeof itemId !== "string" || !KNOWN.has(itemId) || seen.has(itemId)) continue;
    if (typeof note !== "string" || note.trim().length === 0 || note.length > AI_REASON_MAX_LENGTH) continue;
    seen.add(itemId);
    picks.push({ itemId, reason: "ai", source: "ai", note: note.trim() });
    if (picks.length >= AI_PICKS_MAX) break;
  }
  return picks;
}

/** The member's fresh AI picks, or null. */
async function storedPicks(input: PicksInput): Promise<HomePick[] | null> {
  if (!input.db || !input.flags.ai_recommendations || !input.consent) return null;
  const row = await input.db.selectFrom("member_ai_profiles").select(["picks", "generated_at"]).where("member_id", "=", input.memberId).executeTakeFirst();
  if (!row) return null;
  if (input.now.getTime() - row.generated_at.getTime() > AI_PROFILE_FRESH_DAYS * 86_400_000) return null;
  const picks = aiPicksFrom(row.picks);
  return picks.length > 0 ? picks : null;
}

export async function homePicks(input: PicksInput): Promise<PicksResult> {
  if (!input.consent) return { picks: [], personalised: false };
  const stored = await storedPicks(input);
  if (stored && stored.length > 0) return { picks: stored.slice(0, HOME_PICKS), personalised: true };
  if (!input.flags.taste_questions || input.answers.length === 0) return { picks: [], personalised: false };
  const ranked = rankTastePicks(input.answers, businessSlot(input.now), HOME_PICKS);
  return { picks: ranked.map((pick) => ({ itemId: pick.itemId, reason: pick.reason, source: "rules" })), personalised: ranked.length > 0 };
}
