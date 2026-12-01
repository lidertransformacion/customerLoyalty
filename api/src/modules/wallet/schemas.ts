import { PAYER_DOCUMENT_TYPES, PSE_PERSON_TYPES, TOPUP_METHODS, type CreateTopupRequest, type SandboxDecisionRequest } from "@/src/contract/api";

import { z, zCop, zUuid } from "../../lib/validate";

/**
 * Shapes only. The amounts (`WALLET_LIMITS`) are checked by the handler, which answers
 * `422 amount_out_of_range` with `fields.amountCop` saying which limit: a shape error here is a
 * `400 validation_failed`, a rule is a 422.
 *
 * The payer's document and email are read here, passed to the provider and dropped: they are
 * never stored, never audited, never logged.
 */

const psePayer = z
  .object({
    bankCode: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
    personType: z.enum(PSE_PERSON_TYPES),
    documentType: z.enum(PAYER_DOCUMENT_TYPES),
    documentNumber: z.string().trim().min(5).max(15),
    email: z.email().max(120),
  })
  .superRefine((payer, issue) => {
    // a passport may carry letters; every other Colombian document is digits
    const pattern = payer.documentType === "PP" ? /^[A-Za-z0-9]{5,15}$/ : /^[0-9]{5,15}$/;
    if (!pattern.test(payer.documentNumber)) issue.addIssue({ code: "custom", path: ["documentNumber"], message: "invalid" });
  });

export const createTopupBody: z.ZodType<CreateTopupRequest> = z.object({
  amountCop: zCop,
  method: z.enum(TOPUP_METHODS),
  pse: psePayer.optional(),
});

export const sandboxDecisionBody: z.ZodType<SandboxDecisionRequest> = z.object({
  outcome: z.enum(["approved", "declined"]),
});

export const idParam = z.object({ id: zUuid });

/** A provider's name in the webhook URL; matched against the one configured, else 404. */
export const providerParam = z.object({ provider: z.string().max(40) });

/** Whatever the provider posted: its signature, not a schema, decides whether it is read. */
export const webhookBody: z.ZodType<unknown> = z.unknown();
