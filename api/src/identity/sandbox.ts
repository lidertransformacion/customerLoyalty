import { randomUUID } from "node:crypto";

import type { IdentityReason } from "@/src/contract/api";

import type { IdentityDecision, IdentityProvider } from "./types";

/**
 * The development provider: no images, no network. Starting a check sends the member to the app's
 * own page `/home/verificar/sandbox?session=<id>`, where they choose what "the provider" answers
 * (`POST /me/identity/sessions/:id/sandbox`). The decision is kept in memory and read back by
 * `fetchDecision`, the same path a real provider's poll takes. It sends no webhooks.
 *
 * THE DOCUMENT NUMBER. A real provider reads the number off the document and the identity module
 * compares its keyed hash with the account's `cedula_hmac`. The sandbox has no document, and the
 * server never holds the member's cédula in clear, so it cannot make one up that matches. Instead
 * an approval says `sandboxDocument: "member"` ("the document is the member's own cédula"), which
 * the identity module takes as a matching hash — only when the provider is this sandbox, which the
 * API refuses to start with in production. To try the other branches:
 *
 *   { outcome: "approved", reason: "cedula_mismatch" }   the document is somebody else's: declined
 *   { outcome: "approved", reason: "registry_invalid" }  the Registraduría says no match: declined
 *   { outcome: "declined", reason: "face_mismatch" }     a plain decline with that reason
 *   { outcome: "resubmission", reason: "document_unreadable" }
 */

export const SANDBOX_IDENTITY_PROVIDER = "sandbox";

/** The app page the sandbox sends the member to (the web builds it). */
export function sandboxIdentityPagePath(sessionId: string): string {
  return `/home/verificar/sandbox?session=${encodeURIComponent(sessionId)}`;
}

export type SandboxOutcome = "approved" | "declined" | "resubmission";

export type SandboxIdentityProvider = IdentityProvider & {
  readonly name: typeof SANDBOX_IDENTITY_PROVIDER;
  /** What the member chose on the sandbox page. */
  decide(providerSessionId: string, outcome: SandboxOutcome, reason?: IdentityReason): void;
};

export function createSandboxIdentityProvider(): SandboxIdentityProvider {
  const decisions = new Map<string, { outcome: SandboxOutcome; reason: IdentityReason | null } | null>();

  const decisionOf = (entry: { outcome: SandboxOutcome; reason: IdentityReason | null }): IdentityDecision => {
    const summary = { sandbox: true, outcome: entry.outcome, ...(entry.reason ? { reason: entry.reason } : {}) };
    if (entry.outcome === "approved") {
      return {
        status: "approved",
        documentType: "CC",
        sandboxDocument: entry.reason === "cedula_mismatch" ? "other" : "member",
        registryMatch: entry.reason === "registry_invalid" ? "no_match" : "full_match",
        summary,
      };
    }
    return { status: entry.outcome, reason: entry.reason ?? (entry.outcome === "declined" ? "face_mismatch" : "document_unreadable"), summary };
  };

  return {
    name: SANDBOX_IDENTITY_PROVIDER,
    createSession: async ({ sessionId }) => {
      const providerSessionId = `sbx_${randomUUID()}`;
      decisions.set(providerSessionId, null);
      return { providerSessionId, redirectUrl: sandboxIdentityPagePath(sessionId) };
    },
    fetchDecision: async (providerSessionId) => {
      const entry = decisions.get(providerSessionId);
      // after a restart the memory is empty: still pending until the member decides again
      if (!entry) return { status: "pending", summary: { sandbox: true } };
      return decisionOf(entry);
    },
    verifyWebhook: () => null,
    decide: (providerSessionId, outcome, reason) => {
      decisions.set(providerSessionId, { outcome, reason: reason ?? null });
    },
  };
}

export function isSandboxIdentityProvider(provider: IdentityProvider | null): provider is SandboxIdentityProvider {
  return provider !== null && provider.name === SANDBOX_IDENTITY_PROVIDER && typeof (provider as Partial<SandboxIdentityProvider>).decide === "function";
}
