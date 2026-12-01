import { COUNTER_TOKEN_PREFIX, type CounterTokenResponse } from "@/src/contract/api";
import { COUNTER_TOKEN_REFRESH_SECONDS, COUNTER_TOKEN_SECONDS } from "@/src/data/rules";

/**
 * The code the counter scans: a signed token from `GET /me/counter-token` that lives two minutes.
 *
 * The app asks for a new one every minute while the code is on screen, so the one being shown
 * always has time left. When the network fails it keeps showing the last code while that code is
 * still good, tries again sooner and sooner, and once the code has run out it says so plainly
 * instead of showing something the counter would refuse. Pure: the clock is handed in.
 */

export type TokenSlot = {
  token: string;
  /** When to ask for the next one. */
  renewAtMs: number;
  /** From here on the code is not shown: it would not survive the walk to the scanner. */
  deadAtMs: number;
};

/** A code is hidden in its last seconds: the cashier still has to scan it and send it. */
export const TOKEN_MARGIN_MS = 10_000;

const SHORTEST_RENEWAL_MS = 5000;
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 15_000;

/**
 * What the app keeps of an answer. The phone's clock may be wrong, so the expiry the server sent
 * is only trusted to shorten the life of the code, never to stretch it past the two minutes of the rule.
 */
export function slotFrom(response: CounterTokenResponse, nowMs: number): TokenSlot | null {
  if (typeof response.token !== "string" || !response.token.startsWith(COUNTER_TOKEN_PREFIX)) return null;
  const longest = COUNTER_TOKEN_SECONDS * 1000;
  const said = Date.parse(response.expiresAt) - nowMs;
  const life = Number.isFinite(said) && said > 0 ? Math.min(said, longest) : longest;
  const asked = Number.isFinite(response.refreshAfterSeconds) && response.refreshAfterSeconds > 0 ? response.refreshAfterSeconds : COUNTER_TOKEN_REFRESH_SECONDS;
  const renewIn = Math.max(SHORTEST_RENEWAL_MS, Math.min(asked * 1000, life - 2 * TOKEN_MARGIN_MS));
  return {
    token: response.token,
    renewAtMs: nowMs + renewIn,
    deadAtMs: nowMs + Math.max(0, life - TOKEN_MARGIN_MS),
  };
}

export type TokenView =
  /** Asking for the first code. */
  | { kind: "loading" }
  /** A code to show. `stale`: the last renewal failed and this one is living on borrowed time. */
  | { kind: "ready"; token: string; stale: boolean }
  /** No code that the counter would accept, and no way to get one right now. */
  | { kind: "offline" };

export function tokenView(slot: TokenSlot | null, nowMs: number, failures: number): TokenView {
  if (slot && nowMs < slot.deadAtMs) return { kind: "ready", token: slot.token, stale: failures > 0 };
  return failures > 0 ? { kind: "offline" } : { kind: "loading" };
}

/** How long until the next request for a code: at once without one, sooner and sooner retries after a failure. */
export function renewDelay(slot: TokenSlot | null, nowMs: number, failures: number): number {
  if (failures > 0) return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(failures - 1, 6));
  if (!slot) return 0;
  return Math.max(0, slot.renewAtMs - nowMs);
}

/** How long until the code on screen stops being shown, or null when there is none. */
export function untilDead(slot: TokenSlot | null, nowMs: number): number | null {
  if (!slot) return null;
  return Math.max(0, slot.deadAtMs - nowMs);
}
