import {
  CONSENT_PURPOSES,
  CONTACT_KINDS,
  IDENTITY_CONSENT_PURPOSES,
  GENDERS,
  TASTE_ALONE,
  TASTE_QUESTIONS,
  isMultiChoice,
  type AddContactRequest,
  type ChangePasswordRequest,
  type CreateRedemptionRequest,
  type HomeQuery,
  type IdentityConsentPurpose,
  type OptionalConsentPurpose,
  type SetConsentRequest,
  type SetProfileDetailsRequest,
  type SetTasteAnswersRequest,
  type TasteAnswerInput,
  type TasteQuestion,
  type UpdateMeRequest,
} from "@/src/contract/api";
import { rewardById, type RewardId } from "@/src/data/rules";

import { oneShapeOf, z, zLocale, zName, zPasswordInput, zStoreId, zUuid } from "../../lib/validate";

/** Shapes of what the signed-in member sends. Rules with their own error code are judged by the handlers. */

export const updateMeBody = z.strictObject({
  name: zName.optional(),
  homeStoreId: zStoreId.nullable().optional(),
  locale: zLocale.optional(),
}) satisfies z.ZodType<UpdateMeRequest>;

/**
 * Any of the seven purposes parses, and (schema 11) `biometrics`: the handler answers
 * `422 consent_required` for the three of the required box, which the contract asks for, where an
 * enum of the optional four would have answered a plain 400. Hence the cast: past the handler's
 * first line it is an optional purpose or the biometric one.
 */
export const consentParams = z.object({ purpose: z.enum([...CONSENT_PURPOSES, ...IDENTITY_CONSENT_PURPOSES]) }) as unknown as z.ZodType<{
  purpose: OptionalConsentPurpose | IdentityConsentPurpose;
}>;

export const setConsentBody = z.strictObject({ granted: z.boolean() }) satisfies z.ZodType<SetConsentRequest>;

export const changePasswordBody = z.strictObject({
  currentPassword: zPasswordInput,
  newPassword: zPasswordInput,
}) satisfies z.ZodType<ChangePasswordRequest>;

export const addContactBody = z.strictObject({
  kind: z.enum(CONTACT_KINDS),
  // an email address is at most 254 characters; `contacts.ts` normalises and judges the value
  value: z.string().min(3).max(254),
}) satisfies z.ZodType<AddContactRequest>;

export const idParams = z.object({ id: zUuid });

/** A ledger id as the app got it in `lastLedgerId`: a decimal string that fits a bigint. */
export const zLedgerId = z.string().regex(/^\d{1,18}$/);

export const homeQuery = z.object({ since: zLedgerId.optional() }) satisfies z.ZodType<HomeQuery>;

export const createRedemptionBody = z.strictObject({
  rewardId: z.custom<RewardId>((value) => typeof value === "string" && rewardById(value) !== undefined),
}) satisfies z.ZodType<CreateRedemptionRequest>;

const tasteAnswer = z.discriminatedUnion(
  "question",
  (Object.keys(TASTE_QUESTIONS) as TasteQuestion[]).map((question) =>
    z.strictObject({ question: z.literal(question), answer: z.enum(TASTE_QUESTIONS[question] as unknown as [string, ...string[]]) }),
  ) as unknown as [z.ZodObject<{ question: z.ZodLiteral<TasteQuestion>; answer: z.ZodEnum<Record<string, string>> }>],
  // every question of the contract, each with its own answers: the type the contract names
) as unknown as z.ZodType<TasteAnswerInput>;

/** The most entries a request can carry: every answer of every multi-choice question, one of each other. */
const MAX_TASTE_ENTRIES = (Object.keys(TASTE_QUESTIONS) as TasteQuestion[]).reduce(
  (sum, question) => sum + (isMultiChoice(question) ? TASTE_QUESTIONS[question].length : 1),
  0,
);

/**
 * What the answers may be, besides each answer belonging to its question:
 * - a one-answer question at most once; a multi-choice one (`TASTE_MULTI_CHOICE`) as often as it has
 *   answers, each answer at most once;
 * - an answer that stands alone (`TASTE_ALONE`: «Solo café», «No preparo en casa») with nothing else
 *   of its question.
 */
export function tasteAnswersProblem(answers: readonly { question: TasteQuestion; answer: string }[]): string | null {
  const seen = new Map<TasteQuestion, Set<string>>();
  for (const { question, answer } of answers) {
    const set = seen.get(question) ?? new Set<string>();
    if (set.has(answer)) return "repeated";
    if (set.size > 0 && !isMultiChoice(question)) return "one_answer";
    set.add(answer);
    seen.set(question, set);
  }
  for (const [question, set] of seen) {
    const alone = (TASTE_ALONE[question] ?? []) as readonly string[];
    if (set.size > 1 && [...set].some((answer) => alone.includes(answer))) return "alone";
  }
  return null;
}

export const tasteAnswersBody = z.strictObject({
  // an empty list clears them
  answers: z
    .array(tasteAnswer)
    .max(MAX_TASTE_ENTRIES)
    .refine((answers) => tasteAnswersProblem(answers) === null),
}) satisfies z.ZodType<SetTasteAnswersRequest>;

/**
 * `PUT /me/profile-details`: `save`, `decline` or `erase`. The shape only: `consent` other than
 * `true` is `422 consent_required` and the range of the birth year (18 to 100 years ago) is
 * `400 validation_failed { birthYear: "out_of_range" }`, both said by the handler, which knows the year.
 */
const saveShape = z.strictObject({
  action: z.literal("save"),
  gender: z.enum(GENDERS).nullable().optional(),
  birthYear: z.number().int().nullable().optional(),
  consent: z.boolean().optional(),
});

export const profileDetailsBody = oneShapeOf<SetProfileDetailsRequest>((raw) => {
  if (raw.action === "save") return saveShape as unknown as z.ZodType<SetProfileDetailsRequest>;
  if (raw.action === "decline") return z.strictObject({ action: z.literal("decline") });
  if (raw.action === "erase") return z.strictObject({ action: z.literal("erase") });
  return z.strictObject({ action: z.enum(["save", "decline", "erase"]) }) as unknown as z.ZodType<SetProfileDetailsRequest>;
});
