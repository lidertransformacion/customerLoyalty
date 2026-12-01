import {
  REDEMPTION_VOID_REASONS,
  REVERSAL_REASONS,
  type ConsumeRedemptionRequest,
  type CounterRedeemRequest,
  type CounterSearchRequest,
  type CounterPasswordResetRequest,
  type CounterTodayQuery,
  type IdSeenRequest,
  type IdentityInPersonRequest,
  type RegisterPurchaseRequest,
  type ResolveMemberRequest,
  type ReversePurchaseRequest,
  type VoidRedemptionRequest,
} from "@/src/contract/api";
import type { RewardId } from "@/src/data/rules";

import { oneShapeOf, z, zCedulaInput, zUuid } from "../../lib/validate";

/**
 * Shapes only. What a rule decides is left to the rule, so the cashier hears the code the
 * contract promises and not a generic `validation_failed`: the amount range is
 * `amount_out_of_range` (`assertPurchaseAllowed`), the receipt is `receipt_format_invalid`
 * (`requireReceiptRef`), a reference that is not ours is `member_ref_invalid`
 * (`verifyMemberRef`), a cedula that cannot be one is judged by `cedulaParts`.
 */

/** Opaque and signed; `verifyMemberRef` says whether it is ours. Bounded so nothing huge is decoded. */
const zMemberRef = z.string().max(1000);

const tokenShape = z.strictObject({
  token: z.string().min(1).max(400),
  purpose: z.enum(["identify", "redeem"]).optional(),
  // a candidateRef (`LBC1.`) or a memberRef (`LBR1.`); which one, and whether it is ours, is the handler's
  expect: zMemberRef.optional(),
  input: z.enum(["camera", "keyboard"]).optional(),
});
const cedulaShape = z.strictObject({ cedula: zCedulaInput });

/** Either the scanned QR or the typed cedula, never both. */
export const resolveBody: z.ZodType<ResolveMemberRequest> = oneShapeOf<ResolveMemberRequest>((raw) => ("token" in raw ? tokenShape : cedulaShape));

export const idSeenBody: z.ZodType<IdSeenRequest> = z.strictObject({ memberRef: zMemberRef, cedula: zCedulaInput });

/** Schema 11. Booleans, both present; whether both are TRUE is `checks_incomplete`, said by the rule. */
export const identityInPersonBody: z.ZodType<IdentityInPersonRequest> = z.strictObject({
  memberRef: zMemberRef,
  cedula: zCedulaInput,
  checks: z.strictObject({ originalDocument: z.boolean(), photoMatches: z.boolean() }),
});

export const registerPurchaseBody: z.ZodType<RegisterPurchaseRequest> = z.strictObject({
  memberRef: zMemberRef,
  receiptRef: z.string().max(200),
  amountCop: z.number().int(),
  grainAmountCop: z.number().int().min(0).optional(),
});

export const idParam = z.strictObject({ id: zUuid });

export const reversePurchaseBody: z.ZodType<ReversePurchaseRequest> = z.strictObject({
  reason: z.enum(REVERSAL_REASONS),
  note: z.string().max(280).optional(),
});

export const consumeRedemptionBody: z.ZodType<ConsumeRedemptionRequest> = z.strictObject({ memberRef: zMemberRef, redemptionId: zUuid });

export const passwordResetBody: z.ZodType<CounterPasswordResetRequest> = z.strictObject({
  cedula: zCedulaInput,
  // booleans, all three present; whether all three are TRUE is `checks_incomplete`, said by the rule
  checks: z.strictObject({ originalDocument: z.boolean(), photoMatches: z.boolean(), nameMatches: z.boolean() }),
});

export const todayQuery: z.ZodType<CounterTodayQuery> = z.strictObject({ scope: z.enum(["mine", "store"]).optional() });

/* ---------- 0002: search, redemption at the till, void ---------- */

/** Something that looks like an address, trimmed and lower-cased. Exact match: no wildcard survives. */
const zSearchEmail = z
  .string()
  .max(254)
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.string().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/));

/**
 * The name as typed, whitespace collapsed. Its rules (letters, spaces, apostrophes and hyphens; two
 * words) are judged by `search.ts`, so a short name is `{ name: "too_short" }` and not a shape error.
 */
const zSearchName = z
  .string()
  .max(100)
  .transform((value) => value.replace(/\s+/g, " ").trim());

/** `{ email }` or `{ name }`, never both. */
export const searchBody: z.ZodType<CounterSearchRequest> = oneShapeOf<CounterSearchRequest>((raw) =>
  "email" in raw ? z.strictObject({ email: zSearchEmail }) : z.strictObject({ name: zSearchName }),
);

/** The reward is judged by `redeemAtCounter` (`400 validation_failed { rewardId }`, after the account checks). */
export const redeemBody: z.ZodType<CounterRedeemRequest> = z.strictObject({
  presenceRef: z.string().min(1).max(1000),
  rewardId: z.string().min(1).max(40) as unknown as z.ZodType<RewardId>,
});

export const voidRedemptionBody: z.ZodType<VoidRedemptionRequest> = z.strictObject({
  reason: z.enum(REDEMPTION_VOID_REASONS),
  note: z.string().max(280).optional(),
});
