import { IDENTITY_REASONS, type IdentitySandboxRequest, type StartIdentityRequest } from "@/src/contract/api";

import { z, zUuid } from "../../lib/validate";

/**
 * Shapes only. Whether the consent box was ticked and the text version is the current one is a
 * rule (`422 consent_required`), said by the handler, so the app can tell it from a malformed request.
 */
export const startBody = z.object({
  acceptBiometrics: z.boolean(),
  consentVersion: z.string().max(60),
}) as unknown as z.ZodType<StartIdentityRequest>;

export const sandboxBody: z.ZodType<IdentitySandboxRequest> = z.object({
  outcome: z.enum(["approved", "declined", "resubmission"]),
  reason: z.enum(IDENTITY_REASONS).optional(),
});

export const idParam = z.object({ id: zUuid });

/** A provider's name in the webhook URL; matched against the one configured, else 404. */
export const providerParam = z.object({ provider: z.string().max(40) });

/** Whatever the provider posted: its signature, not a schema, decides whether it is read. */
export const webhookBody: z.ZodType<unknown> = z.unknown();
