import { describe, expect, it } from "vitest";

import { roadFill, stopAt } from "./reward-road";

const COSTS = [150, 300, 1000];

describe("roadFill: the balance on the road of rewards", () => {
  it("fills stop by stop, in proportion between two stops", () => {
    expect(roadFill(0, COSTS)).toBe(0);
    expect(roadFill(75, COSTS)).toBeCloseTo(0.5 / 3);
    expect(roadFill(150, COSTS)).toBeCloseTo(1 / 3);
    expect(roadFill(225, COSTS)).toBeCloseTo(1.5 / 3);
    expect(roadFill(300, COSTS)).toBeCloseTo(2 / 3);
    expect(roadFill(650, COSTS)).toBeCloseTo(2.5 / 3);
    expect(roadFill(1000, COSTS)).toBe(1);
    expect(roadFill(4000, COSTS)).toBe(1);
  });

  it("is empty without rewards, and the stops sit evenly", () => {
    expect(roadFill(500, [])).toBe(0);
    expect([0, 1, 2].map((index) => stopAt(index, 3))).toEqual([1 / 3, 2 / 3, 1]);
  });
});
