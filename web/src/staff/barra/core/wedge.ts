import type { ScanInput } from "@/src/contract/api";

import { isWholeCode } from "./query";

/**
 * A USB (keyboard-wedge) scanner types the code as fast keystrokes and then Enter. When no field
 * has the focus those keystrokes would go nowhere; this reads them from the page instead. Pure:
 * the page feeds it each key with the time it came.
 *
 * Only a burst that starts with `LBT1.` (the app) or `BRJ1.` (a Wallet pass) becomes a code; anything a person types slowly is dropped,
 * so nothing typed by hand is ever posted by surprise.
 *
 * It also tells a scanner from a person (review S5): a scanner leaves a few milliseconds between
 * keys, a person at least five or six times more. `inputOfKeys` says which one typed the code, so
 * the reports count as "typed" only what a person really typed.
 */
export type Wedge = { buffer: string; lastAt: number; maxGap: number };

export const EMPTY_WEDGE: Wedge = { buffer: "", lastAt: 0, maxGap: 0 };

/** A scanner types far faster than this between keys; a person does not. Bursts slower than this are dropped. */
export const WEDGE_GAP_MS = 80;

/**
 * The widest gap between two keys of a scanner. USB readers type every 2 to 20 ms; the fastest
 * person, holding a key down, repeats at 30 to 50 ms and types a 65-character code far slower.
 */
export const SCANNER_GAP_MS = 35;

/** Who typed a code: a USB reader (a fast, even burst) or a person. */
export type KeyInput = "scanner" | "keyboard";

/**
 * The contract's word for a code that a machine read off the member's screen. `ScanInput` has no
 * `"scanner"` yet (`"camera" | "keyboard"`): a USB reader reads the live QR optically, like the
 * camera, so it travels as `"camera"` and `"keyboard"` stays for hand typing only. When the
 * contract gains `"scanner"`, this is the one line to change.
 */
export const SCANNER_SCAN_INPUT: ScanInput = "camera";

/** What the page sends as `input` for a code typed by `who`. */
export function scanInputOf(who: KeyInput): ScanInput {
  return who === "scanner" ? SCANNER_SCAN_INPUT : "keyboard";
}

/** The app's rotating QR and the card code of a Wallet pass. */
const PREFIXES = ["LBT1.", "BRJ1."] as const;

/** The buffer can still become a code: it is the start of a prefix, or begins with a whole one. */
function canBecomeCode(buffer: string): boolean {
  return PREFIXES.some((prefix) => prefix.startsWith(buffer.slice(0, prefix.length)));
}

export function feedWedge(wedge: Wedge, key: string, now: number): { wedge: Wedge; code: string | null; input: KeyInput | null } {
  const gap = now - wedge.lastAt;
  const keep = gap <= WEDGE_GAP_MS && wedge.buffer !== "";
  const fresh = keep ? wedge.buffer : "";
  const maxGap = keep ? Math.max(wedge.maxGap, gap) : 0;
  if (key === "Enter" || key === "Tab") {
    const code = isWholeCode(fresh) ? fresh : null;
    return { wedge: EMPTY_WEDGE, code, input: code ? (maxGap <= SCANNER_GAP_MS ? "scanner" : "keyboard") : null };
  }
  if (key.length !== 1) return { wedge: { buffer: fresh, lastAt: now, maxGap }, code: null, input: null };
  const buffer = fresh + key;
  // keep only what can still become a code
  if (!canBecomeCode(buffer)) {
    return { wedge: { buffer: canBecomeCode(key) ? key : "", lastAt: now, maxGap: 0 }, code: null, input: null };
  }
  if (isWholeCode(buffer)) {
    return { wedge: EMPTY_WEDGE, code: buffer, input: maxGap <= SCANNER_GAP_MS ? "scanner" : "keyboard" };
  }
  return { wedge: { buffer: buffer.slice(0, 80), lastAt: now, maxGap }, code: null, input: null };
}

/* ---------- the same question for a field that has the focus ---------- */

/** The times of the last keys typed into a field. */
export type KeyTrace = readonly number[];

export const EMPTY_TRACE: KeyTrace = [];

const TRACE_LENGTH = 96;

/** One printable key typed into the field at `now`. */
export function traceKey(trace: KeyTrace, now: number): KeyTrace {
  const next = [...trace, now];
  return next.length > TRACE_LENGTH ? next.slice(next.length - TRACE_LENGTH) : next;
}

/**
 * Who typed the last `length` characters of a field: a scanner when (nearly) every one of them
 * came as a key, in one burst with no gap above `SCANNER_GAP_MS`. A paste, an autofill or anything
 * slower is a person: when in doubt, "keyboard".
 */
export function inputOfKeys(trace: KeyTrace, length: number): KeyInput {
  if (length <= 0) return "keyboard";
  // a scanner's Enter, a dropped key: allow a little slack, never half a code
  const needed = Math.max(2, Math.ceil(length * 0.9));
  if (trace.length < needed) return "keyboard";
  const burst = trace.slice(-Math.min(length, trace.length));
  for (let index = 1; index < burst.length; index += 1) {
    if ((burst[index] ?? 0) - (burst[index - 1] ?? 0) > SCANNER_GAP_MS) return "keyboard";
  }
  return "scanner";
}
