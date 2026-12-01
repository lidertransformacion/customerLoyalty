import type { CreateInviteCodeRequest, InviteCodeView, UpdateInviteCodeRequest } from "@/src/contract/api";

import { dateKeyOf, dayEndIso } from "./dates";
import { cleanLine, hasIssues, parseWhole, type Checked, type Issues } from "./forms";

/**
 * Invitaciones: the codes a cohort signs up with. A code is chosen or generated, has a label,
 * a number of uses, maybe a last day and a store, and can be switched off.
 */

/** Mirrors `INVITE_MAX_USES` of the API: a sanity bound, not a program rule. */
export const INVITE_MAX_USES = 100_000;

export type InviteField = "code" | "label" | "maxUses" | "expiresOn" | "storeId";

export const INVITE_FIELD_PATHS: Readonly<Record<InviteField, readonly string[]>> = {
  code: ["code"],
  label: ["label"],
  maxUses: ["maxUses"],
  expiresOn: ["expiresAt"],
  storeId: ["storeId"],
};

export type InviteDraft = {
  /** Empty: the API generates one (`BRUJULA-7K3Q`). */
  code: string;
  label: string;
  maxUses: string;
  /** `YYYY-MM-DD`, the last day it works (Bogotá), or empty for no end. */
  expiresOn: string;
  storeId: string | null;
};

export const EMPTY_INVITE_DRAFT: InviteDraft = { code: "", label: "", maxUses: "", expiresOn: "", storeId: null };

export function draftFromInvite(view: InviteCodeView): InviteDraft {
  return {
    code: view.code,
    label: view.label,
    maxUses: String(view.maxUses),
    expiresOn: dateKeyOf(view.expiresAt),
    storeId: view.storeId,
  };
}

/** Upper case, no spaces: how the API stores it. */
export function normaliseInviteCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

export function isInviteCode(value: string): boolean {
  return /^[A-Z0-9][A-Z0-9-]{3,31}$/.test(normaliseInviteCode(value));
}

function checkShared(draft: InviteDraft, now: Date, minUses: number): { issues: Issues<InviteField>; label: string; maxUses: number | null; expiresAt: string | null } {
  const issues: Issues<InviteField> = {};
  const label = cleanLine(draft.label);
  if (label.length === 0) issues.label = "required";
  else if (label.length > 80) issues.label = "too_long";
  const maxUses = draft.maxUses.trim() ? parseWhole(draft.maxUses) : null;
  if (!draft.maxUses.trim()) issues.maxUses = "required";
  else if (maxUses === null) issues.maxUses = "invalid";
  else if (maxUses < Math.max(1, minUses) || maxUses > INVITE_MAX_USES) issues.maxUses = "out_of_range";
  let expiresAt: string | null = null;
  if (draft.expiresOn) {
    expiresAt = dayEndIso(draft.expiresOn);
    if (expiresAt === null) issues.expiresOn = "invalid";
    else if (new Date(expiresAt).getTime() <= now.getTime()) issues.expiresOn = "out_of_range";
  }
  return { issues, label, maxUses, expiresAt };
}

export function checkNewInvite(draft: InviteDraft, now: Date): Checked<CreateInviteCodeRequest, InviteField> {
  const { issues, label, maxUses, expiresAt } = checkShared(draft, now, 1);
  const code = normaliseInviteCode(draft.code);
  if (code && !isInviteCode(code)) issues.code = "invalid";
  if (hasIssues(issues) || maxUses === null) return { ok: false, issues };
  return {
    ok: true,
    value: {
      ...(code ? { code } : {}),
      label,
      maxUses,
      expiresAt,
      storeId: draft.storeId,
    },
  };
}

/** Code and store are fixed once created; label, uses and last day can change. */
export function checkInviteChanges(view: InviteCodeView, draft: InviteDraft, now: Date): Checked<UpdateInviteCodeRequest | null, InviteField> {
  const { issues, label, maxUses, expiresAt } = checkShared(draft, now, view.uses);
  // a last day already gone that nobody touched is not the admin's mistake
  if (issues.expiresOn === "out_of_range" && draft.expiresOn === dateKeyOf(view.expiresAt)) delete issues.expiresOn;
  if (hasIssues(issues) || maxUses === null) return { ok: false, issues };
  const changes: UpdateInviteCodeRequest = {};
  if (label !== view.label) changes.label = label;
  if (maxUses !== view.maxUses) changes.maxUses = maxUses;
  if (draft.expiresOn !== dateKeyOf(view.expiresAt)) changes.expiresAt = expiresAt;
  return { ok: true, value: Object.keys(changes).length > 0 ? changes : null };
}

/** `off` switched off; `expired` past its last day; `used_up` no uses left; `open` someone can sign up with it. */
export type InviteState = "off" | "expired" | "used_up" | "open";

export function inviteState(view: InviteCodeView, now: Date): InviteState {
  if (!view.active) return "off";
  if (view.expiresAt && new Date(view.expiresAt).getTime() <= now.getTime()) return "expired";
  if (view.uses >= view.maxUses) return "used_up";
  return "open";
}

/** Share of the uses taken, 0..1, for the thin bar under a code. */
export function inviteUsage(view: InviteCodeView): number {
  if (view.maxUses <= 0) return 0;
  return Math.min(1, Math.max(0, view.uses / view.maxUses));
}

/** Open codes first, then the newest. */
export function sortInvites(items: readonly InviteCodeView[], now: Date): InviteCodeView[] {
  return [...items].sort((a, b) => {
    const openA = inviteState(a, now) === "open" ? 0 : 1;
    const openB = inviteState(b, now) === "open" ? 0 : 1;
    if (openA !== openB) return openA - openB;
    return b.createdAt.localeCompare(a.createdAt);
  });
}
