import type { PolicyView, PublishPolicyRequest } from "@/src/contract/api";

import { localDateTimeIso } from "./dates";
import { hasIssues, type Checked, type Issues } from "./forms";

/**
 * Políticas: the versions of the data policy and the terms a sign-up accepts. A version is never
 * edited; a correction is a new one. The one in force is the newest whose date has arrived.
 */

export type PolicyField = "version" | "dataPolicyUrl" | "termsUrl" | "effectiveFrom";

export const POLICY_FIELD_PATHS: Readonly<Record<PolicyField, readonly string[]>> = {
  version: ["version"],
  dataPolicyUrl: ["dataPolicyUrl"],
  termsUrl: ["termsUrl"],
  effectiveFrom: ["effectiveFrom"],
};

export type PolicyDraft = {
  version: string;
  dataPolicyUrl: string;
  termsUrl: string;
  /** `YYYY-MM-DDTHH:mm` on a Bogotá clock, or empty for "now". */
  effectiveFrom: string;
};

/** A new version starts from the links of the one in force: usually only the date in the name changes. */
export function draftFromPolicy(current: PolicyView | null): PolicyDraft {
  return {
    version: "",
    dataPolicyUrl: current?.dataPolicyUrl ?? "",
    termsUrl: current?.termsUrl ?? "",
    effectiveFrom: "",
  };
}

export function isPolicyVersion(value: string): boolean {
  return /^[0-9A-Za-z._-]{1,32}$/.test(value);
}

/** `https://` and nothing else, no spaces, a real URL. */
export function isHttpsUrl(value: string): boolean {
  if (!value.startsWith("https://") || /\s/.test(value) || value.length > 500) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** How far back a publication may be dated: the API allows five minutes for the clock of the laptop. */
const PAST_TOLERANCE_MS = 5 * 60 * 1000;

export function checkPolicy(draft: PolicyDraft, existing: readonly PolicyView[], now: Date): Checked<PublishPolicyRequest, PolicyField> {
  const issues: Issues<PolicyField> = {};
  const version = draft.version.trim();
  if (!version) issues.version = "required";
  else if (!isPolicyVersion(version)) issues.version = "invalid";
  else if (existing.some((policy) => policy.version === version)) issues.version = "taken";
  const dataPolicyUrl = draft.dataPolicyUrl.trim();
  const termsUrl = draft.termsUrl.trim();
  if (!dataPolicyUrl) issues.dataPolicyUrl = "required";
  else if (!isHttpsUrl(dataPolicyUrl)) issues.dataPolicyUrl = "invalid";
  if (!termsUrl) issues.termsUrl = "required";
  else if (!isHttpsUrl(termsUrl)) issues.termsUrl = "invalid";
  let effectiveFrom: string | undefined;
  if (draft.effectiveFrom) {
    const iso = localDateTimeIso(draft.effectiveFrom);
    if (iso === null) issues.effectiveFrom = "invalid";
    else if (new Date(iso).getTime() < now.getTime() - PAST_TOLERANCE_MS) issues.effectiveFrom = "out_of_range";
    else effectiveFrom = iso;
  }
  if (hasIssues(issues)) return { ok: false, issues };
  return { ok: true, value: { version, dataPolicyUrl, termsUrl, ...(effectiveFrom ? { effectiveFrom } : {}) } };
}

export type PolicyState = "current" | "scheduled" | "past";

/** The newest version whose date has arrived; ties broken by the version name, as the API does. */
export function currentPolicy(items: readonly PolicyView[], now: Date): PolicyView | null {
  const arrived = items.filter((policy) => new Date(policy.effectiveFrom).getTime() <= now.getTime());
  arrived.sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.version.localeCompare(a.version));
  return arrived[0] ?? null;
}

export function policyState(policy: PolicyView, items: readonly PolicyView[], now: Date): PolicyState {
  if (new Date(policy.effectiveFrom).getTime() > now.getTime()) return "scheduled";
  return currentPolicy(items, now)?.version === policy.version ? "current" : "past";
}

/** Newest date first. */
export function sortPolicies(items: readonly PolicyView[]): PolicyView[] {
  return [...items].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.version.localeCompare(a.version));
}
