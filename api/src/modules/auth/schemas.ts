import type { LoginCodeRequest, LoginWithCodeRequest, SignupRequest } from "@/src/contract/api";

import { z, zLocale, zName, zStoreId } from "../../lib/validate";

/**
 * What the forms of the door send. Shapes only: whether the number can be a mobile, whether the
 * proof is good and whether the required box is ticked are judged by the handlers, because each
 * of those refusals has its own code in the contract.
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

/** ISO 3166-1 alpha-2, as the selector sends it; case is folded by the handler. */
const zCountry = z.string().regex(/^[A-Za-z]{2}$/);
const zPhoneInput = z.string().min(1).max(40);
/** An email address is at most 254 characters; `otp/service.ts` normalises and judges the value. */
const zEmailInput = z.string().min(3).max(254);

export const signupBody = z.strictObject({
  name: zName,
  // 29-Dec: the phone in E.164 as the server gave it back, with the proof that it received a code
  phone: zPhoneInput,
  phoneProof: z.string().min(1).max(128),
  // judged against `invite_codes` by the handler; an empty field is "none typed"
  inviteCode: z.string().max(64).optional(),
  policyVersion: z.string().min(1).max(64),
  consents: signupConsents,
  homeStoreId: zStoreId.optional(),
  locale: zLocale.optional(),
}) satisfies z.ZodType<SignupRequest>;

// 29-Dec: the mobile or (while the email door is on) the email; the handler insists on exactly one
export const codeRequestBody = z.strictObject({
  phone: zPhoneInput.optional(),
  email: zEmailInput.optional(),
  country: zCountry.optional(),
  locale: zLocale.optional(),
  // Cloudflare Turnstile's token; bounded, never logged
  turnstileToken: z.string().min(1).max(2048).optional(),
}) satisfies z.ZodType<LoginCodeRequest>;

export const codeLoginBody = z.strictObject({
  phone: zPhoneInput.optional(),
  email: zEmailInput.optional(),
  country: zCountry.optional(),
  // six digits as sent; spaces are tolerated and stripped before the sender sees it
  code: z.string().min(1).max(16),
}) satisfies z.ZodType<LoginWithCodeRequest>;
