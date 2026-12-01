import { describe, expect, it } from "vitest";

import type { CounterMemberView, ResolveMemberResponse } from "@/src/contract/api";

import {
  afterRedeem,
  afterResolve,
  alreadyPosted,
  CODE_HOLD_MS,
  EMPTY_SCAN_MEMORY,
  expectOf,
  forgetCode,
  forgetPresence,
  openVisit,
  PRESENCE_MARGIN_MS,
  presenceState,
  redemptionsToday,
  remember,
  unremember,
  visitExpired,
} from "./flow";

const T0 = Date.parse("2026-11-30T15:00:00.000Z");
const TOKEN = "LBT1.FIRST";
const TOKEN2 = "LBT1.SECOND";

function member(over: Partial<CounterMemberView> = {}): CounterMemberView {
  return {
    firstName: "Laura",
    lastInitial: "G",
    cedulaLast4: "4321",
    status: "active",
    level: "rumbo",
    cerezas: 420,
    verificationLevel: 1,
    isNew: false,
    firstTimeAtStore: false,
    purchasesToday: 0,
    canRedeem: true,
    redemptionsFrozenUntil: null,
    activeRedemption: null,
    redeemedToday: 0,
    ...over,
  };
}

function resolved(over: Partial<ResolveMemberResponse> = {}, at = T0): ResolveMemberResponse {
  return {
    memberRef: "LBR1.one",
    expiresAt: new Date(at + 10 * 60_000).toISOString(),
    identifiedBy: "qr",
    member: member(),
    ...over,
  };
}

describe("the presence of a visit", () => {
  it("a QR read at Buscar is held, so the first reward needs no second read", () => {
    const visit = openVisit(resolved(), { via: "scan", code: { token: TOKEN, input: "camera" }, now: T0 });
    expect(visit.presence).toBeNull();
    expect(presenceState(visit, T0 + 5_000)).toEqual({ kind: "code_held", token: TOKEN, input: "camera", expect: "LBR1.one" });
  });

  it("the held code is forgotten after 100 seconds: the scanner opens", () => {
    const visit = openVisit(resolved(), { via: "scan", code: { token: TOKEN, input: "keyboard" }, now: T0 });
    expect(presenceState(visit, T0 + CODE_HOLD_MS).kind).toBe("code_held");
    expect(presenceState(visit, T0 + CODE_HOLD_MS + 1)).toEqual({ kind: "scan_needed", expect: "LBR1.one" });
  });

  it("a typed cedula holds no code: tapping a reward opens the scanner", () => {
    const visit = openVisit(resolved({ identifiedBy: "cedula" }), { via: "cedula", now: T0 });
    expect(visit.code).toBeNull();
    expect(presenceState(visit, T0)).toEqual({ kind: "scan_needed", expect: "LBR1.one" });
  });

  it("a fresh presence opens the sheet directly, until it is close to its end", () => {
    const visit = afterResolve(
      openVisit(resolved({ identifiedBy: "cedula" }), { via: "cedula", now: T0 }),
      resolved({ memberRef: "LBR1.two", presenceRef: "LBP1.p", presenceExpiresAt: new Date(T0 + 180_000).toISOString() }),
      { token: TOKEN, input: "camera" },
      T0,
    );
    expect(visit.memberRef).toBe("LBR1.two");
    expect(presenceState(visit, T0 + 1_000)).toEqual({ kind: "fresh", presenceRef: "LBP1.p" });
    // near the end, the held code (if still young) is used to ask for a new one
    const short = { ...visit, presence: { ref: "LBP1.p", expiresAt: T0 + 60_000 } };
    expect(presenceState(short, T0 + 60_000 - PRESENCE_MARGIN_MS + 1)).toEqual({
      kind: "code_held",
      token: TOKEN,
      input: "camera",
      expect: "LBR1.two",
    });
    // and when the code is old too, the scanner
    expect(presenceState(visit, T0 + 180_000 - PRESENCE_MARGIN_MS + 1).kind).toBe("scan_needed");
  });

  it("one code pays for one reward: after a redemption the code and the presence are gone", () => {
    const visit = openVisit(
      resolved({ presenceRef: "LBP1.p", presenceExpiresAt: new Date(T0 + 180_000).toISOString() }),
      { via: "scan", code: { token: TOKEN, input: "camera" }, now: T0 },
    );
    expect(presenceState(visit, T0).kind).toBe("fresh");
    const after = afterRedeem(visit, member({ cerezas: 120, redeemedToday: 1 }));
    expect(after.member.cerezas).toBe(120);
    expect(presenceState(after, T0 + 1_000)).toEqual({ kind: "scan_needed", expect: "LBR1.one" });
  });

  it("token_expired and spent presences send the cashier back to the scanner", () => {
    const visit = openVisit(resolved(), { via: "scan", code: { token: TOKEN, input: "camera" }, now: T0 });
    expect(presenceState(forgetCode(visit), T0).kind).toBe("scan_needed");
    expect(presenceState(forgetPresence(visit), T0).kind).toBe("scan_needed");
  });

  it("expects the candidateRef of a name search while it is alive, then the memberRef", () => {
    const visit = openVisit(resolved(), { via: "name", candidateRef: "LBC1.cand", code: { token: TOKEN, input: "camera" }, now: T0 });
    expect(expectOf(visit, T0 + 60_000)).toBe("LBC1.cand");
    expect(expectOf(visit, T0 + 5 * 60_000)).toBe("LBR1.one");
    expect(presenceState(visit, T0 + 1_000)).toMatchObject({ kind: "code_held", expect: "LBC1.cand" });
  });

  it("knows when the memberRef has run out", () => {
    const visit = openVisit(resolved(), { via: "scan", now: T0 });
    expect(visitExpired(visit, T0 + 9 * 60_000)).toBe(false);
    expect(visitExpired(visit, T0 + 10 * 60_000)).toBe(true);
  });

  it("counts the day's redemptions against one", () => {
    expect(redemptionsToday(member({ redeemedToday: 0 }))).toEqual({ done: 0, cap: 1, reached: false });
    expect(redemptionsToday(member({ redeemedToday: 1 }))).toEqual({ done: 1, cap: 1, reached: true });
    expect(redemptionsToday(member({ redeemedToday: undefined }))).toEqual({ done: 0, cap: 1, reached: false });
  });
});

describe("what the camera already posted", () => {
  it("never posts the same code twice for the same purpose while it can be alive", () => {
    let memory = remember(EMPTY_SCAN_MEMORY, TOKEN, "identify", T0);
    expect(alreadyPosted(memory, TOKEN, "identify", T0 + 500)).toBe(true);
    expect(alreadyPosted(memory, TOKEN, "redeem", T0 + 500)).toBe(false);
    expect(alreadyPosted(memory, TOKEN2, "identify", T0 + 500)).toBe(false);
    expect(alreadyPosted(memory, TOKEN, "identify", T0 + 120_000)).toBe(false);
    memory = remember(memory, TOKEN2, "redeem", T0 + 121_000);
    // old entries are dropped as new ones come
    expect([...memory.keys()]).toEqual(["redeem|LBT1.SECOND"]);
  });

  it("a post that got no answer can be tried again", () => {
    const memory = unremember(remember(EMPTY_SCAN_MEMORY, TOKEN, "identify", T0), TOKEN, "identify");
    expect(alreadyPosted(memory, TOKEN, "identify", T0 + 1)).toBe(false);
  });
});
