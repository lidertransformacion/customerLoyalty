import { describe, expect, it } from "vitest";

import { niceDomain } from "./chart-math";
import { axisCount, change, count, decimal, money, percent, readRatio, share, shortCount, shortMoney, xOfY } from "./numbers";

describe("numbers for a Colombian reader", () => {
  it("writes percentages with a decimal comma when it matters", () => {
    expect(percent(0.42)).toBe("42%");
    expect(percent(0.0456)).toBe("4,6%");
    expect(percent(0.05)).toBe("5%");
    expect(percent(1)).toBe("100%");
    expect(percent(74 / 742)).toBe("10%");
    expect(percent(null)).toBe("—");
    expect(percent(0.4235, 1)).toBe("42,4%");
  });

  it("writes counts and pesos with a thousands dot", () => {
    expect(count(1248)).toBe("1.248");
    expect(count(null)).toBe("—");
    expect(count(-1050)).toBe("−1.050");
    expect(money(833_000)).toBe("$833.000");
    expect(money(83.33)).toBe("$83");
    expect(money(null)).toBe("—");
    expect(decimal(83.333)).toBe("83,3");
  });

  it("shortens axis labels", () => {
    expect(shortMoney(850_000)).toBe("$850 mil");
    expect(shortMoney(1_250_000)).toBe("$1,3 M");
    expect(shortMoney(12_000_000)).toBe("$12 M");
    expect(shortMoney(500)).toBe("$500");
    expect(shortCount(12_400)).toBe("12,4 mil");
    expect(shortCount(950)).toBe("950");
    expect(shortCount(-40)).toBe("−40");
    // the cerezas axis keeps the minus sign below zero
    expect(axisCount(-200)).toBe("−200");
    expect(axisCount(-12_500)).toBe("−12,5 mil");
    expect(axisCount(-0)).toBe("0");
    expect(niceDomain([120, -80], { integer: true }).ticks.map(axisCount)).toEqual(["−100", "−50", "0", "50", "100", "150"]);
  });

  it("writes x of y", () => {
    expect(xOfY(14, 1031, "de")).toBe("14 de 1.031");
  });
});

describe("ratios", () => {
  it("prints the percentage only when the API says it is sufficient", () => {
    expect(readRatio({ numerator: 14, denominator: 31, value: 14 / 31, sufficient: true, reason: null }, "de")).toEqual({
      kind: "value",
      value: 14 / 31,
      big: "45%",
      detail: "14 de 31",
    });
    expect(readRatio({ numerator: 3, denominator: 7, value: null, sufficient: false, reason: "small_base" }, "de")).toEqual({
      kind: "insufficient",
      detail: "3 de 7",
      reason: "small_base",
    });
  });

  it("never prints a value the API sent with sufficient false", () => {
    const reading = readRatio({ numerator: 3, denominator: 7, value: 0.43, sufficient: false, reason: "small_base" }, "de");
    expect(reading.kind).toBe("insufficient");
  });
});

describe("change against the previous period", () => {
  it("says up, down or the same", () => {
    expect(change(112, 100, "igual")).toEqual({ direction: "up", text: "+12%" });
    expect(change(92, 100, "igual")).toEqual({ direction: "down", text: "−8,0%" });
    expect(change(100, 100, "igual")).toEqual({ direction: "flat", text: "igual" });
  });

  it("has nothing to say without a base", () => {
    expect(change(5, 0, "igual")).toBeNull();
    expect(change(5, null, "igual")).toBeNull();
    expect(change(null, 5, "igual")).toBeNull();
  });

  it("computes shares safely", () => {
    expect(share(1, 4)).toBe(0.25);
    expect(share(1, 0)).toBe(0);
    expect(share(5, 4)).toBe(1);
  });
});
