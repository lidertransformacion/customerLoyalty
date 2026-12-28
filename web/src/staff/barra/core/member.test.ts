import { describe, expect, it } from "vitest";

import type { CounterMemberView } from "@/src/contract/api";

import { cameraProblemOf, detectIntervalMs, isCounterCode } from "./camera";
import { canRedeemSomething, clockTime, displayName, firstNameOf, rewardChoices } from "./member";

function member(over: Partial<CounterMemberView> = {}): CounterMemberView {
  return {
    firstName: "Laura",
    lastInitial: "G",
    cedulaLast4: "4321",
    status: "active",
    level: "rumbo",
    cerezas: 260,
    verificationLevel: 1,
    isNew: false,
    firstTimeAtStore: false,
    purchasesToday: 0,
    canRedeem: true,
    redemptionsFrozenUntil: null,
    activeRedemption: null,
    redeemedToday: 0,
    rewards: [
      { id: "cappuccino", cost: 300, requiredLevel: 1, available: false, blockedBy: "insufficient" },
      { id: "invite", cost: 150, requiredLevel: 1, available: true, blockedBy: null },
      { id: "bagPaz", cost: 1000, requiredLevel: 2, available: false, blockedBy: "verification_required" },
    ],
    ...over,
  };
}

describe("the rewards on the card", () => {
  it("each with the reason a cashier can act on", () => {
    expect(rewardChoices(member())).toEqual([
      { id: "cappuccino", cost: 300, requiredLevel: 1, block: { kind: "insufficient", missing: 40 } },
      { id: "invite", cost: 150, requiredLevel: 1, block: null },
      // the most useful reason first (review N7): what is missing, not only "not yet"
      { id: "bagPaz", cost: 1000, requiredLevel: 2, block: { kind: "insufficient", missing: 740 } },
    ]);
    expect(canRedeemSomething(member())).toBe(true);
  });

  it("says the level-2 verification only when nothing more useful stands in the way", () => {
    const rich = rewardChoices(member({ cerezas: 1200 }));
    expect(rich.find((c) => c.id === "bagPaz")?.block).toEqual({ kind: "verification", level: 2 });
    const capped = rewardChoices(member({ cerezas: 1200, redeemedToday: 1 }));
    expect(capped.find((c) => c.id === "bagPaz")?.block).toEqual({ kind: "daily" });
    // the first-redemption cedula is something the lead can do now: it stays first
    const unseen = rewardChoices(
      member({
        verificationLevel: 0,
        rewards: [{ id: "cappuccino", cost: 300, requiredLevel: 1, available: false, blockedBy: "verification_required" }],
      }),
    );
    expect(unseen[0]?.block).toEqual({ kind: "verification", level: 1 });
  });

  it("one redemption a day closes every reward", () => {
    const choices = rewardChoices(member({ redeemedToday: 1 }));
    expect(choices.find((c) => c.id === "invite")?.block).toEqual({ kind: "daily" });
    expect(canRedeemSomething(member({ redeemedToday: 1 }))).toBe(false);
  });

  it("a suspended account redeems nothing", () => {
    expect(rewardChoices(member({ status: "suspended" })).every((c) => c.block?.kind === "suspended")).toBe(true);
  });

  it("works it out from the rules when an older server sends no rewards", () => {
    const choices = rewardChoices(member({ rewards: undefined, cerezas: 320, verificationLevel: 0 }));
    // 0016: the small rewards no longer wait for the cedula; the bag (level 1) does, and the counter can give that level
    expect(choices.map((c) => [c.id, c.block?.kind ?? null])).toEqual([
      ["cappuccino", null],
      ["invite", null],
      ["bagPaz", "verification"],
    ]);
    const seen = rewardChoices(member({ rewards: undefined, cerezas: 320 }));
    expect(seen.map((c) => [c.id, c.block?.kind ?? null])).toEqual([
      ["cappuccino", null],
      ["invite", null],
      ["bagPaz", "insufficient"],
    ]);
  });
});

describe("names and times", () => {
  it("first name and initial", () => {
    expect(displayName({ firstName: "Laura", lastInitial: "G" })).toBe("Laura G.");
    expect(displayName({ firstName: "Laura", lastInitial: "G." })).toBe("Laura G.");
    expect(displayName({ firstName: "Laura", lastInitial: "" })).toBe("Laura");
    expect(firstNameOf({ firstName: "María José" })).toBe("María");
  });

  it("a clock time in Bogotá", () => {
    // non-breaking spaces: "p. m." never wraps on its own (review N5)
    expect(clockTime("2026-11-30T20:42:00.000Z")).toMatch(/^3:42\u00a0p\.\u00a0?m\.$/);
    expect(clockTime("2026-11-30T20:42:00.000Z")).not.toMatch(/ /);
    expect(clockTime("nope")).toBe("");
  });
});

describe("the camera", () => {
  it("names what went wrong", () => {
    expect(cameraProblemOf({ name: "NotAllowedError" })).toBe("refused");
    expect(cameraProblemOf({ name: "NotFoundError" })).toBe("missing");
    expect(cameraProblemOf({ name: "OverconstrainedError" })).toBe("missing");
    expect(cameraProblemOf({ name: "NotReadableError" })).toBe("busy");
    expect(cameraProblemOf(new Error("x"))).toBe("failed");
    expect(cameraProblemOf(null)).toBe("failed");
  });

  it("posts only the member's code", () => {
    expect(isCounterCode("LBT1.ABC")).toBe(true);
    expect(isCounterCode("BRJ1.ABC")).toBe(true);
    expect(isCounterCode("https://libertario.co")).toBe(false);
    expect(detectIntervalMs("native")).toBeLessThan(detectIntervalMs("zxing"));
  });
});
