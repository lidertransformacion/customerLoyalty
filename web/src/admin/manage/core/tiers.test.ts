import { describe, expect, it } from "vitest";

import type { TierConfigView } from "@/src/contract/api";
import { DEFAULT_TIER_RULES } from "@/src/data/rules";

import { checkTierDraft, draftFromConfig, parseMultiplier, parsePesos, tierIssuesFromServer } from "./tiers";

const view: TierConfigView = {
  version: 1,
  windowDays: 90,
  graceDays: 30,
  levels: DEFAULT_TIER_RULES.levels,
  note: "Propuesta",
  proposal: true,
  createdAt: "2026-11-30T12:00:00.000Z",
  createdBy: null,
};

describe("Gestión → Tarjetas", () => {
  it("reads numbers the way people type them", () => {
    expect(parsePesos("1.500.000")).toBe(1_500_000);
    expect(parsePesos("$ 600 000")).toBe(600_000);
    expect(parsePesos("1,5")).toBeNull();
    expect(parseMultiplier("1,10")).toBe(1100);
    expect(parseMultiplier("×1.25")).toBe(1250);
    expect(parseMultiplier("uno")).toBeNull();
  });

  it("opens the version in force and saves it back unchanged, with a reason", () => {
    const draft = draftFromConfig(view);
    expect(draft.levels[2]).toMatchObject({ tier: "oro", minVisits: "24", minSpendCop: "1.500.000", multiplier: "1,25" });
    expect(checkTierDraft(draft)).toEqual({ ok: false, issues: { note: "required" } });
    const result = checkTierDraft({ ...draft, note: "Umbrales aprobados" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.levels.map((level) => level.minSpendCop)).toEqual([0, 600_000, 1_500_000, 3_500_000]);
      expect(result.value.levels[3]?.perks.filter((perk) => perk.secret)).toHaveLength(1);
      expect(result.value.proposal).toBe(true);
    }
  });

  it("refuses thresholds that do not strictly increase, field by field", () => {
    const draft = draftFromConfig(view);
    draft.levels[2]!.minVisits = "12";
    draft.levels[3]!.minSpendCop = "abc";
    draft.levels[1]!.perks.push({ icon: "meeting", title: " ", body: "", secret: true });
    const result = checkTierDraft({ ...draft, note: "Prueba" });
    expect(result).toEqual({
      ok: false,
      issues: { "levels.oro.minVisits": "not_increasing", "levels.negra.minSpendCop": "invalid", "levels.plata.perks.4.title": "required" },
    });
  });

  it("keeps the server's reasons on the same paths", () => {
    expect(tierIssuesFromServer({ "levels.oro.minVisits": "not_increasing", note: "weird" })).toEqual({ "levels.oro.minVisits": "not_increasing", note: "invalid" });
  });
});
