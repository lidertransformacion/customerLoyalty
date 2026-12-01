import { COUNTER_TOKEN_REFRESH_SECONDS, COUNTER_TOKEN_SECONDS } from "@/src/data/rules";
import { describe, expect, it } from "vitest";

import { renewDelay, slotFrom, TOKEN_MARGIN_MS, tokenView, untilDead } from "./counter-token";

const NOW = Date.parse("2026-11-30T15:00:00.000Z");
const LIFE = COUNTER_TOKEN_SECONDS * 1000;

function answer(expiresInMs = LIFE, refreshAfterSeconds = COUNTER_TOKEN_REFRESH_SECONDS, token = "LBT1.ABCDEFGH234567") {
  return { token, expiresAt: new Date(NOW + expiresInMs).toISOString(), refreshAfterSeconds };
}

describe("the code for the counter", () => {
  it("is renewed a minute in, long before its two minutes run out", () => {
    const slot = slotFrom(answer(), NOW);
    expect(slot).not.toBeNull();
    expect(slot!.renewAtMs - NOW).toBe(COUNTER_TOKEN_REFRESH_SECONDS * 1000);
    expect(slot!.deadAtMs - NOW).toBe(LIFE - TOKEN_MARGIN_MS);
    expect(slot!.renewAtMs).toBeLessThan(slot!.deadAtMs);
  });

  it("is refused when it is not one of ours", () => {
    expect(slotFrom(answer(LIFE, 60, "libertario:counter:LBT-1234-ABC"), NOW)).toBeNull();
    expect(slotFrom(answer(LIFE, 60, ""), NOW)).toBeNull();
  });

  it("a phone whose clock runs ahead still gets the two minutes of the rule, never more", () => {
    // the phone thinks the code expired three minutes ago: the server's expiry cannot be used
    const ahead = slotFrom(answer(-180_000), NOW);
    expect(ahead!.deadAtMs - NOW).toBe(LIFE - TOKEN_MARGIN_MS);
    // the phone thinks the code lives ten minutes: it does not
    const behind = slotFrom(answer(600_000), NOW);
    expect(behind!.deadAtMs - NOW).toBe(LIFE - TOKEN_MARGIN_MS);
  });

  it("a code with little life left is renewed sooner, but never in a tight loop", () => {
    const short = slotFrom(answer(40_000), NOW);
    expect(short!.renewAtMs - NOW).toBe(20_000);
    const almostGone = slotFrom(answer(8000), NOW);
    expect(almostGone!.renewAtMs - NOW).toBe(5000);
    expect(almostGone!.deadAtMs).toBe(NOW);
  });

  it("trusts the server on how often to renew, and falls on the rule when it does not say", () => {
    expect(slotFrom(answer(LIFE, 30), NOW)!.renewAtMs - NOW).toBe(30_000);
    expect(slotFrom(answer(LIFE, 0), NOW)!.renewAtMs - NOW).toBe(COUNTER_TOKEN_REFRESH_SECONDS * 1000);
  });

  it("shows the code while it is good, and says nothing is wrong", () => {
    const slot = slotFrom(answer(), NOW);
    expect(tokenView(slot, NOW + 30_000, 0)).toEqual({ kind: "ready", token: "LBT1.ABCDEFGH234567", stale: false });
  });

  it("without network it keeps the last code while that code is still good, and says so", () => {
    const slot = slotFrom(answer(), NOW);
    expect(tokenView(slot, NOW + 70_000, 2)).toEqual({ kind: "ready", token: "LBT1.ABCDEFGH234567", stale: true });
  });

  it("once the code has run out and there is no way to renew it, it says offline instead of showing a dead code", () => {
    const slot = slotFrom(answer(), NOW);
    expect(tokenView(slot, slot!.deadAtMs, 3)).toEqual({ kind: "offline" });
    expect(tokenView(null, NOW, 1)).toEqual({ kind: "offline" });
  });

  it("is loading before the first answer, and between a dead code and the next one", () => {
    expect(tokenView(null, NOW, 0)).toEqual({ kind: "loading" });
    const slot = slotFrom(answer(), NOW);
    expect(tokenView(slot, slot!.deadAtMs + 1, 0)).toEqual({ kind: "loading" });
  });

  it("asks at once without a code, and at the renewal time with one", () => {
    expect(renewDelay(null, NOW, 0)).toBe(0);
    const slot = slotFrom(answer(), NOW);
    expect(renewDelay(slot, NOW, 0)).toBe(60_000);
    expect(renewDelay(slot, NOW + 59_000, 0)).toBe(1000);
    expect(renewDelay(slot, NOW + 90_000, 0)).toBe(0);
  });

  it("after a failure it tries again in 2, 4, 8 seconds, at most 15", () => {
    const slot = slotFrom(answer(), NOW);
    expect([1, 2, 3, 4, 5, 12].map((failures) => renewDelay(slot, NOW, failures))).toEqual([2000, 4000, 8000, 15_000, 15_000, 15_000]);
  });

  it("knows how long the code on screen has left", () => {
    expect(untilDead(null, NOW)).toBeNull();
    const slot = slotFrom(answer(), NOW);
    expect(untilDead(slot, NOW)).toBe(LIFE - TOKEN_MARGIN_MS);
    expect(untilDead(slot, NOW + LIFE)).toBe(0);
  });
});
