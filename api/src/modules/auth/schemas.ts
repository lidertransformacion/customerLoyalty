import type { LoginRequest, PasswordResetConsumeRequest, SignupRequest } from "@/src/contract/api";

import { z, zCedulaInput, zLocale, zName, zPasswordInput, zStoreId } from "../../lib/validate";

/**
 * What the three forms of the entrance send. Shapes only: whether a cedula can be one, whether a
 * password is good enough and whether the required box is ticked are judged by the handlers,
 * because each of those refusals has its own code in the contract.
 */

/**
 * The seven purposes. The three of the required box must be present (ticked or not: an unticked
 * one is `422 consent_required`, a missing one is a malformed request). The optional ones start
 * unticked, so leaving one out means "no".
 */
const signupConsents = z.strictObject({
  adult: z.boolean(),
  data_treatment: z.boolean(),
  terms: z.boolean(),
  personalisation: z.boolean().default(false),
  marketing_whatsapp: z.boolean().default(false),
  marketing_email: z.boolean().default(false),
  marketing_sms: z.boolean().default(false),
});

export const signupBody = z.strictObject({
  name: zName,
  cedula: zCedulaInput,
  password: zPasswordInput,
  // judged against `invite_codes` by the handler; an empty field is "none typed"
  inviteCode: z.string().max(64).optional(),
  policyVersion: z.string().min(1).max(64),
  consents: signupConsents,
  homeStoreId: zStoreId.optional(),
  locale: zLocale.optional(),
}) satisfies z.ZodType<SignupRequest>;

export const loginBody = z.strictObject({
  cedula: zCedulaInput,
  password: zPasswordInput,
}) satisfies z.ZodType<LoginRequest>;

export const resetConsumeBody = z.strictObject({
  cedula: zCedulaInput,
  // eight characters as issued; spaces and dashes are tolerated and stripped before hashing
  code: z.string().min(1).max(32),
  newPassword: zPasswordInput,
}) satisfies z.ZodType<PasswordResetConsumeRequest>;
