import type { CounterMemberView, IdentifiedBy, ResolveMemberResponse, ResolvePurpose, ScanInput } from "@/src/contract/api";
import { CANDIDATE_REF_MINUTES, COUNTER_TOKEN_SECONDS, MEMBER_DAILY_REDEMPTIONS } from "@/src/data/rules";

/**
 * One customer at the till, from the moment the page finds them to "Siguiente cliente".
 * Typing finds; only the member's live QR spends. Pure: time is passed in, nothing is stored
 * anywhere but in the page's memory, and the page forgets all of it when the visit ends.
 */

/** How the member was found before any code was read. Mirrors the server's `via`. */
export type FoundVia = "scan" | "cedula" | "name" | "email";

/** A code read in this visit, kept in memory only, so a reward can be asked for without reading it again. */
export type HeldCode = { token: string; input: ScanInput; readAt: number };

/** A `presenceRef` the server minted for a redemption: three minutes, one reward. */
export type Presence = { ref: string; expiresAt: number };

export type Visit = {
  memberRef: string;
  memberRefExpiresAt: number;
  identifiedBy: IdentifiedBy;
  via: FoundVia;
  /** From a name or email search; the server checks the QR belongs to that person. */
  candidateRef: string | null;
  candidateAt: number | null;
  member: CounterMemberView;
  code: HeldCode | null;
  presence: Presence | null;
};

/** A read code stays usable for this long, then the page asks for it again (spec: at most 100 seconds). */
export const CODE_HOLD_MS = 100_000;

/** A presence this close to its end is not used to open the sheet: reading and tapping take time. */
export const PRESENCE_MARGIN_MS = 20_000;

/** A candidateRef is sent as `expect` only while it is surely alive; then the memberRef takes its place. */
const CANDIDATE_MARGIN_MS = 30_000;

/**
 * What the page does when a reward is tapped:
 * - `fresh`: a presence is in hand, open the sheet;
 * - `code_held`: ask `counter.resolve { token, purpose: "redeem", expect, input }`, then the sheet;
 * - `scan_needed`: open the scanner ("Lee de nuevo el código de Laura para canjear").
 */
export type PresenceState =
  | { kind: "fresh"; presenceRef: string }
  | { kind: "code_held"; token: string; input: ScanInput; expect: string }
  | { kind: "scan_needed"; expect: string };

function parseTime(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : fallback;
}

/** The `expect` of the next QR read: the candidateRef while it is alive, else the memberRef. */
export function expectOf(visit: Visit, now: number): string {
  if (visit.candidateRef && visit.candidateAt !== null && now - visit.candidateAt < CANDIDATE_REF_MINUTES * 60_000 - CANDIDATE_MARGIN_MS) {
    return visit.candidateRef;
  }
  return visit.memberRef;
}

export function presenceState(visit: Visit, now: number): PresenceState {
  if (visit.presence && visit.presence.expiresAt - now > PRESENCE_MARGIN_MS) return { kind: "fresh", presenceRef: visit.presence.ref };
  const expect = expectOf(visit, now);
  if (visit.code && now - visit.code.readAt <= CODE_HOLD_MS && now >= visit.code.readAt) {
    return { kind: "code_held", token: visit.code.token, input: visit.code.input, expect };
  }
  return { kind: "scan_needed", expect };
}

/** A visit opened by `counter.resolve`. `code` is the token read (null for a typed cedula). */
export function openVisit(
  response: ResolveMemberResponse,
  how: { via: FoundVia; candidateRef?: string | null; code?: { token: string; input: ScanInput } | null; now: number },
): Visit {
  const visit: Visit = {
    memberRef: response.memberRef,
    memberRefExpiresAt: parseTime(response.expiresAt, how.now + 10 * 60_000),
    identifiedBy: response.identifiedBy,
    via: how.via,
    candidateRef: how.candidateRef ?? null,
    candidateAt: how.candidateRef ? how.now : null,
    member: response.member,
    code: how.code ? { token: how.code.token, input: how.code.input, readAt: how.now } : null,
    presence: null,
  };
  return withPresenceOf(visit, response, how.now);
}

function withPresenceOf(visit: Visit, response: ResolveMemberResponse, now: number): Visit {
  if (!response.presenceRef) return visit;
  return {
    ...visit,
    presence: { ref: response.presenceRef, expiresAt: parseTime(response.presenceExpiresAt, now + 3 * 60_000) },
  };
}

/**
 * A QR read on the member's card (purpose `redeem`, or `identify` after a cedula). The newer
 * memberRef replaces the old one; the candidateRef stays for the next `expect`.
 */
export function afterResolve(visit: Visit, response: ResolveMemberResponse, code: { token: string; input: ScanInput }, now: number): Visit {
  return withPresenceOf(
    {
      ...visit,
      memberRef: response.memberRef,
      memberRefExpiresAt: parseTime(response.expiresAt, now + 10 * 60_000),
      identifiedBy: response.identifiedBy,
      member: response.member,
      code: { token: code.token, input: code.input, readAt: now },
      presence: null,
    },
    response,
    now,
  );
}

/** One code pays for one reward: after a redemption the page forgets the code and the presence. */
export function afterRedeem(visit: Visit, member: CounterMemberView): Visit {
  return { ...visit, member, code: null, presence: null };
}

/** `token_expired`: the code in memory is dead; the next tap opens the scanner. */
export function forgetCode(visit: Visit): Visit {
  return { ...visit, code: null, presence: null };
}

/** `presence_expired`, `presence_used`, `presence_invalid`: read the code again. */
export function forgetPresence(visit: Visit): Visit {
  return { ...visit, code: null, presence: null };
}

export function withMember(visit: Visit, member: CounterMemberView): Visit {
  return { ...visit, member };
}

/** The memberRef ran out: whatever the page shows of this person is stale and goes away. */
export function visitExpired(visit: Visit, now: number): boolean {
  return now >= visit.memberRefExpiresAt;
}

/** "Canjes hoy: 0 de 1". */
export function redemptionsToday(member: CounterMemberView): { done: number; cap: number; reached: boolean } {
  const done = member.redeemedToday ?? 0;
  return { done, cap: MEMBER_DAILY_REDEMPTIONS, reached: done >= MEMBER_DAILY_REDEMPTIONS };
}

/* ------------------------------------------------------------------ */
/* What the camera (or the USB scanner) has already posted            */
/* ------------------------------------------------------------------ */

/**
 * The same string is never posted twice for the same purpose while it can still be alive. The
 * camera sees a code many times a second; without this, one code would make a call per frame.
 */
export type ScanMemory = ReadonlyMap<string, number>;

export const EMPTY_SCAN_MEMORY: ScanMemory = new Map();

function keyOf(token: string, purpose: ResolvePurpose): string {
  return `${purpose}|${token}`;
}

export function alreadyPosted(memory: ScanMemory, token: string, purpose: ResolvePurpose, now: number): boolean {
  const at = memory.get(keyOf(token, purpose));
  return at !== undefined && now - at < COUNTER_TOKEN_SECONDS * 1000;
}

export function remember(memory: ScanMemory, token: string, purpose: ResolvePurpose, now: number): ScanMemory {
  const next = new Map<string, number>();
  for (const [key, at] of memory) if (now - at < COUNTER_TOKEN_SECONDS * 1000) next.set(key, at);
  next.set(keyOf(token, purpose), now);
  return next;
}

/** The post failed for want of a connection: the same code may be posted again. */
export function unremember(memory: ScanMemory, token: string, purpose: ResolvePurpose): ScanMemory {
  const next = new Map(memory);
  next.delete(keyOf(token, purpose));
  return next;
}
