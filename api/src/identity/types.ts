import type { IdentityReason } from "@/src/contract/api";

import type { IdentityDocumentType, IdentityRegistryMatch } from "../db/types";

/**
 * The seam between the identity module and a verification provider (document + liveness). Everything
 * `modules/identity` knows about a provider is this interface; a provider is one file beside this one
 * (`sandbox.ts`, `didit.ts`) and one branch in `index.ts`. See `README.md` in this folder.
 *
 * Rules every provider keeps:
 *   - The member does the check on the provider's own page; no image ever reaches this server.
 *   - The provider is told an opaque reference of the member (`memberRef`, our internal id), never
 *     the cédula, the name or a contact.
 *   - `documentNumber` / `personalNumber` of a decision exist only so the identity module can hash
 *     them with the cédula key and compare; nobody stores, audits or logs them.
 *   - Statuses are normalised to `IdentityProviderStatus`; the identity module decides what they do.
 *   - A provider never touches the database: it answers, the module settles.
 */

/** A provider's word, normalised. `expired` is also the server's own (it gives up waiting). */
export type IdentityProviderStatus = "pending" | "approved" | "declined" | "resubmission" | "expired" | "error";

export type CreateIdentitySessionInput = {
  /** Our session id (`identity_sessions.id`): the provider's `vendor_data`, so a notice can name it. */
  sessionId: string;
  /** Opaque internal reference of the member (their id). Never the cédula. */
  memberRef: string;
  /** Where the provider's server posts its notices (`/api/v1/identity/webhook/<name>`). */
  callbackUrl: string;
  /** Where the provider sends the member back: the app's result page of this session. */
  returnUrl: string;
  /** How long the provider should keep the link open, in seconds. */
  expiresInSeconds: number;
};

export type IdentitySessionStart = { providerSessionId: string; redirectUrl: string };

/**
 * A decision as the identity module needs it, and nothing more. Every field but `status` is
 * optional: a pending session has none of them.
 */
export type IdentityDecision = {
  status: IdentityProviderStatus;
  /** Why it was declined or must be repeated, when the provider says. */
  reason?: IdentityReason | null;
  /** The number printed on the document, as read. ONLY to hash and compare; never stored nor logged. */
  documentNumber?: string | null;
  /** A second number some documents carry (the provider's `personal_number`). Same rules. */
  personalNumber?: string | null;
  documentType?: IdentityDocumentType | null;
  /** The Registraduría check (database validation), when the provider ran one. */
  registryMatch?: IdentityRegistryMatch | null;
  /**
   * SANDBOX ONLY. The development provider has no document: it says whether "the document" is the
   * member's own (`member`, the hash matches by construction) or somebody else's (`other`). The
   * identity module honours it only when the provider is the sandbox (refused in production).
   */
  sandboxDocument?: "member" | "other";
  /** Safe facts for `identity_events.payload` (statuses of each check, an event id). No personal data. */
  summary?: Record<string, unknown>;
};

/** A webhook whose signature checked. `status` null: an event the module does not act on. */
export type IdentityWebhookNotice = {
  providerSessionId: string | null;
  /** Our session id, when the provider echoes it (`vendor_data`). */
  sessionId: string | null;
  status: IdentityProviderStatus | null;
  /** Safe facts for the event log (type, event id). No personal data. */
  summary: Record<string, unknown>;
};

export type RequestHeaders = Record<string, string | string[] | undefined>;

export interface IdentityProvider {
  /** Lower case, `^[a-z][a-z0-9_]{1,31}$`: stored on every session and in the webhook URL. */
  readonly name: string;
  createSession(input: CreateIdentitySessionInput): Promise<IdentitySessionStart>;
  /** The decision now, from the provider's API (a webhook is never trusted on its own). */
  fetchDecision(providerSessionId: string): Promise<IdentityDecision>;
  /** Null when the signature (or its timestamp) does not check: the caller answers 401 and changes nothing. */
  verifyWebhook(headers: RequestHeaders, rawBody: string, now: Date): IdentityWebhookNotice | null;
}

/** A provider call that failed (network, timeout, a refusal). The message never holds keys or personal data. */
export class IdentityProviderError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "IdentityProviderError";
  }
}
