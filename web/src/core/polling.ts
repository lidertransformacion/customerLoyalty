/**
 * When the app asks the server "anything new?" (`GET /me`, which is cheap).
 *
 * A purchase is registered by the cashier, so the phone only learns of it by asking. It asks often
 * while the member is standing at the counter (the code is on screen, or a reward is waiting to be
 * handed over), slows down the longer nothing happens, backs off when the network fails, and
 * stops altogether while the page is hidden. Pure: this only says how long to wait.
 */

/** `counter`: the code is on screen or a reward is waiting. `idle`: the app is simply open. */
export type PollMode = "counter" | "idle";

export type PollOutcome = "same" | "changed" | "failed";

export type PollState = {
  /** Checks in a row that found nothing new. */
  quiet: number;
  /** Checks in a row that got no answer. */
  failures: number;
};

export const POLL_START: PollState = { quiet: 0, failures: 0 };

/** The first look after the code opens or the app comes back to the front. */
export const FIRST_POLL_MS = 1500;

/** At the counter: every 3 s for the first half minute, then 5 s, then 8 s, and 15 s from then on. */
const COUNTER_STEPS: readonly { upTo: number; ms: number }[] = [
  { upTo: 10, ms: 3000 },
  { upTo: 22, ms: 5000 },
  { upTo: 40, ms: 8000 },
];
const COUNTER_SLOWEST_MS = 15_000;

/** With the app merely open, once a minute is plenty. */
const IDLE_MS = 60_000;

const FAILURE_BASE_MS = 4000;
const FAILURE_MAX_MS: Record<PollMode, number> = { counter: 30_000, idle: 300_000 };

export function afterPoll(state: PollState, outcome: PollOutcome): PollState {
  if (outcome === "failed") return { quiet: state.quiet, failures: state.failures + 1 };
  if (outcome === "changed") return { quiet: 0, failures: 0 };
  return { quiet: state.quiet + 1, failures: 0 };
}

/** How long to wait before the next check. */
export function pollDelay(mode: PollMode, state: PollState): number {
  const steady = mode === "idle" ? IDLE_MS : (COUNTER_STEPS.find((step) => state.quiet < step.upTo)?.ms ?? COUNTER_SLOWEST_MS);
  if (state.failures <= 0) return steady;
  const backedOff = Math.min(FAILURE_MAX_MS[mode], FAILURE_BASE_MS * 2 ** Math.min(state.failures - 1, 10));
  // a failing network never makes the app ask more often than it would anyway
  return Math.max(steady, backedOff);
}

/** The page is in front of the person: the only time it is worth asking. */
export function shouldPoll(visibility: "visible" | "hidden" | "prerender" | string, signedIn: boolean): boolean {
  return signedIn && visibility === "visible";
}
