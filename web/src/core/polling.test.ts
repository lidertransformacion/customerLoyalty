import { describe, expect, it } from "vitest";

import { afterPoll, FIRST_POLL_MS, POLL_START, pollDelay, shouldPoll, type PollOutcome, type PollState } from "./polling";

function run(outcomes: PollOutcome[], from: PollState = POLL_START): PollState {
  return outcomes.reduce(afterPoll, from);
}

describe("when the app asks for news", () => {
  it("looks quickly the first time", () => {
    expect(FIRST_POLL_MS).toBeLessThanOrEqual(2000);
  });

  it("at the counter it asks every 3 seconds at first", () => {
    expect(pollDelay("counter", POLL_START)).toBe(3000);
    expect(pollDelay("counter", run(Array<PollOutcome>(9).fill("same")))).toBe(3000);
  });

  it("and slows down the longer nothing happens, never past 15 seconds", () => {
    const delays = [10, 21, 22, 39, 40, 200].map((quiet) => pollDelay("counter", run(Array<PollOutcome>(quiet).fill("same"))));
    expect(delays).toEqual([5000, 5000, 8000, 8000, 15_000, 15_000]);
    // never faster again by itself
    let previous = 0;
    for (let quiet = 0; quiet < 80; quiet += 1) {
      const delay = pollDelay("counter", { quiet, failures: 0 });
      expect(delay).toBeGreaterThanOrEqual(previous);
      previous = delay;
    }
  });

  it("something new brings the fast pace back: a purchase is often followed by a reward handed over", () => {
    const slow = run(Array<PollOutcome>(60).fill("same"));
    expect(pollDelay("counter", slow)).toBe(15_000);
    expect(pollDelay("counter", afterPoll(slow, "changed"))).toBe(3000);
  });

  it("with the app merely open, once a minute", () => {
    expect(pollDelay("idle", POLL_START)).toBe(60_000);
    expect(pollDelay("idle", run(["same", "same", "changed"]))).toBe(60_000);
  });

  it("backs off when the network fails: 4, 8, 16 seconds, at most 30 at the counter", () => {
    const delays = [1, 2, 3, 4, 5, 9].map((failures) => pollDelay("counter", { quiet: 0, failures }));
    expect(delays).toEqual([4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });

  it("a failing network never makes it ask more often than it would anyway", () => {
    expect(pollDelay("counter", { quiet: 60, failures: 1 })).toBe(15_000);
    expect(pollDelay("idle", { quiet: 0, failures: 1 })).toBe(60_000);
    expect(pollDelay("idle", { quiet: 0, failures: 30 })).toBe(300_000);
  });

  it("an answer after failures clears them, and keeps what it knew about the quiet", () => {
    const failing = run(["same", "same", "failed", "failed"]);
    expect(failing).toEqual({ quiet: 2, failures: 2 });
    expect(afterPoll(failing, "same")).toEqual({ quiet: 3, failures: 0 });
  });

  it("stops while the page is hidden or nobody is signed in", () => {
    expect(shouldPoll("visible", true)).toBe(true);
    expect(shouldPoll("hidden", true)).toBe(false);
    expect(shouldPoll("prerender", true)).toBe(false);
    expect(shouldPoll("visible", false)).toBe(false);
  });
});
