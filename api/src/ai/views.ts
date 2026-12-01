import type { AdminAiProfileView } from "@/src/contract/api";
import { AI_PROFILE_FRESH_DAYS, AI_SEGMENTS, type AiSegment } from "@/src/data/rules";
import { TASTE_ITEM_NAMES } from "@/src/data/taste";

import type { MemberAiProfileRow } from "../db/types";
import { aiPicksFrom } from "../domain/picks";

const SEGMENTS: ReadonlySet<string> = new Set(AI_SEGMENTS);

/** A stored AI profile as the admin sees it on the member's page. */
export function toAiProfileView(row: MemberAiProfileRow, now: Date): AdminAiProfileView {
  return {
    picks: aiPicksFrom(row.picks).map((pick) => ({ itemId: pick.itemId, name: TASTE_ITEM_NAMES[pick.itemId] ?? null, note: pick.note ?? "" })),
    summary: row.summary,
    segments: row.segments.filter((segment): segment is AiSegment => SEGMENTS.has(segment)),
    model: row.model,
    via: row.via,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costUsd: Number(row.cost_usd),
    generatedAt: row.generated_at.toISOString(),
    fresh: now.getTime() - row.generated_at.getTime() <= AI_PROFILE_FRESH_DAYS * 86_400_000,
  };
}
