import { describe, expect, it } from "vitest";

import type { InviteCodeView } from "@/src/contract/api";

import { checkInviteChanges, checkNewInvite, draftFromInvite, EMPTY_INVITE_DRAFT, inviteState, inviteUsage, sortInvites } from "./invites";

const NOW = new Date("2026-11-30T15:00:00.000Z");

const view = (over: Partial<InviteCodeView> = {}): InviteCodeView => ({
  id: "22222222-2222-4222-8222-222222222222",
  code: "AMIGOS-7K3Q",
  label: "Amigos de la casa",
  maxUses: 50,
  uses: 10,
  expiresAt: "2026-12-31T04:59:59.999Z",
  active: true,
  storeId: "calle-93",
  createdAt: "2026-11-20T15:00:00.000Z",
  ...over,
});

describe("checkNewInvite", () => {
  it("leaves the code out so the API generates one, and reads the last day in Bogotá", () => {
    const result = checkNewInvite({ ...EMPTY_INVITE_DRAFT, label: " Piloto  Calle 93 ", maxUses: "1.000", expiresOn: "2026-12-31", storeId: "calle-93" }, NOW);
    expect(result).toEqual({
      ok: true,
      value: { label: "Piloto Calle 93", maxUses: 1000, expiresAt: "2027-01-01T04:59:59.999Z", storeId: "calle-93" },
    });
  });

  it("upper-cases a chosen code and refuses a malformed one", () => {
    const ok = checkNewInvite({ ...EMPTY_INVITE_DRAFT, code: " amigos-93 ", label: "x", maxUses: "5" }, NOW);
    expect(ok.ok && ok.value.code).toBe("AMIGOS-93");
    expect(checkNewInvite({ ...EMPTY_INVITE_DRAFT, code: "a!", label: "x", maxUses: "5" }, NOW)).toEqual({ ok: false, issues: { code: "invalid" } });
  });

  it("refuses missing label and uses, a past last day and too many uses", () => {
    expect(checkNewInvite({ ...EMPTY_INVITE_DRAFT, expiresOn: "2026-11-01" }, NOW)).toEqual({
      ok: false,
      issues: { label: "required", maxUses: "required", expiresOn: "out_of_range" },
    });
    expect(checkNewInvite({ ...EMPTY_INVITE_DRAFT, label: "x", maxUses: "100001" }, NOW)).toEqual({ ok: false, issues: { maxUses: "out_of_range" } });
    expect(checkNewInvite({ ...EMPTY_INVITE_DRAFT, label: "x", maxUses: "2,5" }, NOW)).toEqual({ ok: false, issues: { maxUses: "invalid" } });
  });

  it("today still counts as a valid last day", () => {
    const result = checkNewInvite({ ...EMPTY_INVITE_DRAFT, label: "x", maxUses: "5", expiresOn: "2026-11-30" }, NOW);
    expect(result.ok).toBe(true);
  });
});

describe("checkInviteChanges", () => {
  it("sends nothing when nothing changed, and only the moved fields otherwise", () => {
    const current = view();
    expect(checkInviteChanges(current, draftFromInvite(current), NOW)).toEqual({ ok: true, value: null });
    expect(checkInviteChanges(current, { ...draftFromInvite(current), maxUses: "60", expiresOn: "" }, NOW)).toEqual({ ok: true, value: { maxUses: 60, expiresAt: null } });
  });

  it("cannot lower the uses below what was already used", () => {
    const current = view({ uses: 10 });
    expect(checkInviteChanges(current, { ...draftFromInvite(current), maxUses: "9" }, NOW)).toEqual({ ok: false, issues: { maxUses: "out_of_range" } });
  });

  it("an expired code keeps its old last day without complaint when only the label changes", () => {
    const current = view({ expiresAt: "2026-11-10T04:59:59.999Z" });
    expect(checkInviteChanges(current, { ...draftFromInvite(current), label: "Viejo" }, NOW)).toEqual({ ok: true, value: { label: "Viejo" } });
  });
});

describe("inviteState", () => {
  it("names off, expired, used up and open in that precedence", () => {
    expect(inviteState(view({ active: false, uses: 50 }), NOW)).toBe("off");
    expect(inviteState(view({ expiresAt: "2026-11-30T14:59:59.000Z" }), NOW)).toBe("expired");
    expect(inviteState(view({ uses: 50 }), NOW)).toBe("used_up");
    expect(inviteState(view({ expiresAt: null }), NOW)).toBe("open");
  });

  it("measures usage and sorts open codes first, newest first", () => {
    expect(inviteUsage(view({ uses: 25 }))).toBe(0.5);
    const sorted = sortInvites(
      [view({ id: "a", active: false, createdAt: "2026-11-29T00:00:00.000Z" }), view({ id: "b", createdAt: "2026-11-01T00:00:00.000Z" }), view({ id: "c", createdAt: "2026-11-20T00:00:00.000Z" })],
      NOW,
    );
    expect(sorted.map((v) => v.id)).toEqual(["c", "b", "a"]);
  });
});
