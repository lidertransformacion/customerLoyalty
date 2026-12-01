import { describe, expect, it } from "vitest";

import {
  DEFAULT_TIER_RULES,
  LEVEL_TIERS,
  addDaysToIsoDate,
  checkTierRules,
  qualifiedTier,
  stepTier,
  tierBonus,
  tierCloseness,
  tierRule,
  tierWindowStart,
  type TierRules,
} from "@/src/data/rules";

/** The rules of the cards (`src/data/rules.ts`), pure: the server and the browser read the same ones. */

const rules = DEFAULT_TIER_RULES;

describe("which card a window qualifies for", () => {
  it("starts everybody at Café, even with nothing in the window", () => {
    expect(qualifiedTier({ visits: 0, spendCop: 0, stores: 0 }, rules)).toBe("cafe");
  });

  it("needs visits AND spend: either alone is not enough", () => {
    expect(qualifiedTier({ visits: 12, spendCop: 599_999, stores: 1 }, rules)).toBe("cafe");
    expect(qualifiedTier({ visits: 11, spendCop: 5_000_000, stores: 3 }, rules)).toBe("cafe");
    expect(qualifiedTier({ visits: 12, spendCop: 600_000, stores: 1 }, rules)).toBe("plata");
  });

  it("takes each threshold inclusive, at the exact boundary", () => {
    expect(qualifiedTier({ visits: 24, spendCop: 1_500_000, stores: 1 }, rules)).toBe("oro");
    expect(qualifiedTier({ visits: 23, spendCop: 1_500_000, stores: 1 }, rules)).toBe("plata");
    expect(qualifiedTier({ visits: 24, spendCop: 1_499_999, stores: 1 }, rules)).toBe("plata");
    expect(qualifiedTier({ visits: 45, spendCop: 3_500_000, stores: 2 }, rules)).toBe("negra");
  });

  it("asks Negra for two different stores in the window", () => {
    expect(qualifiedTier({ visits: 60, spendCop: 9_000_000, stores: 1 }, rules)).toBe("oro");
    expect(qualifiedTier({ visits: 60, spendCop: 9_000_000, stores: 2 }, rules)).toBe("negra");
  });

  it("measures closeness by the weakest condition", () => {
    const plata = tierRule(rules, "plata");
    expect(tierCloseness({ visits: 12, spendCop: 300_000, stores: 1 }, plata)).toBe(0.5);
    expect(tierCloseness({ visits: 10, spendCop: 600_000, stores: 1 }, plata)).toBeCloseTo(10 / 12);
    expect(tierCloseness({ visits: 40, spendCop: 9_000_000, stores: 4 }, plata)).toBe(1);
  });

  it("counts the window from 89 days before today, today included", () => {
    expect(tierWindowStart("2026-11-30", 90)).toBe("2026-09-02");
    expect(addDaysToIsoDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToIsoDate("2027-03-01", -1)).toBe("2027-02-28");
  });
});

describe("moving between cards", () => {
  const today = "2026-11-30";

  it("goes up at once, several steps if the window allows it", () => {
    expect(stepTier({ tier: "cafe", graceUntil: null }, "oro", today, rules)).toEqual({ tier: "oro", graceUntil: null, change: "up" });
  });

  it("starts a grace of 30 days below the card, and keeps the card meanwhile", () => {
    expect(stepTier({ tier: "oro", graceUntil: null }, "cafe", today, rules)).toEqual({ tier: "oro", graceUntil: "2026-12-30", change: "grace_started" });
    expect(stepTier({ tier: "oro", graceUntil: "2026-12-30" }, "cafe", "2026-12-30", rules)).toEqual({ tier: "oro", graceUntil: "2026-12-30", change: null });
  });

  it("after the grace goes down ONE card, and starts a new grace if still below the lower one", () => {
    expect(stepTier({ tier: "oro", graceUntil: "2026-12-30" }, "cafe", "2026-12-31", rules)).toEqual({ tier: "plata", graceUntil: "2027-01-30", change: "down" });
    expect(stepTier({ tier: "oro", graceUntil: "2026-12-30" }, "plata", "2026-12-31", rules)).toEqual({ tier: "plata", graceUntil: null, change: "down" });
    expect(stepTier({ tier: "plata", graceUntil: "2027-01-30" }, "cafe", "2027-01-31", rules)).toEqual({ tier: "cafe", graceUntil: null, change: "down" });
  });

  it("clears the grace when the member qualifies again", () => {
    expect(stepTier({ tier: "oro", graceUntil: "2026-12-30" }, "oro", today, rules)).toEqual({ tier: "oro", graceUntil: null, change: "grace_cleared" });
    expect(stepTier({ tier: "oro", graceUntil: "2026-12-30" }, "negra", today, rules)).toEqual({ tier: "negra", graceUntil: null, change: "up" });
  });

  it("never goes down when down is not allowed (a purchase or a reversal): only the grace", () => {
    expect(stepTier({ tier: "oro", graceUntil: "2026-01-01" }, "cafe", today, rules, { allowDown: false })).toEqual({ tier: "oro", graceUntil: "2026-01-01", change: null });
  });
});

describe("the multiplier", () => {
  it("adds floor(cerezas × (m − 1)): «Bono Plata +7» on 70 cerezas", () => {
    expect(tierBonus(70, 1100)).toBe(7);
    expect(tierBonus(65, 1100)).toBe(6);
    expect(tierBonus(65, 1250)).toBe(16);
    expect(tierBonus(65, 1500)).toBe(32);
    expect(tierBonus(65, 1000)).toBe(0);
    expect(tierBonus(9, 1100)).toBe(0);
  });
});

describe("what the admin may save", () => {
  it("accepts the defaults", () => {
    expect(checkTierRules(rules)).toEqual([]);
  });

  it("refuses thresholds that do not strictly increase, and says where", () => {
    const bad: TierRules = structuredClone(rules);
    bad.levels[2]!.minVisits = 12;
    bad.levels[3]!.minSpendCop = 1_000_000;
    bad.levels[2]!.multiplierPermille = 1050;
    expect(checkTierRules(bad)).toEqual(
      expect.arrayContaining([
        { path: "levels.oro.minVisits", issue: "not_increasing" },
        { path: "levels.negra.minSpendCop", issue: "not_increasing" },
        { path: "levels.oro.multiplierPermille", issue: "not_increasing" },
      ]),
    );
  });

  it("keeps Café at zero and ×1, and perks named", () => {
    const bad: TierRules = structuredClone(rules);
    bad.levels[0]!.minVisits = 1;
    bad.levels[1]!.perks.push({ icon: "coffee", title: "  ", body: "", secret: false });
    expect(checkTierRules(bad)).toEqual(
      expect.arrayContaining([
        { path: "levels.cafe.minVisits", issue: "invalid" },
        { path: "levels.plata.perks.4.title", issue: "required" },
      ]),
    );
  });

  it("reads a stored campaign's old levels as cards", () => {
    expect(LEVEL_TIERS.rumbo).toEqual(["cafe"]);
    expect(LEVEL_TIERS.travesia).toEqual(["plata"]);
    expect(LEVEL_TIERS.origen).toEqual(["oro", "negra"]);
  });
});
