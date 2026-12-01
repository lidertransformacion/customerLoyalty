import type { SetStaffStoreRequest, StaffLoginRequest, StaffPasswordRequest } from "@/src/contract/api";

import { oneShapeOf, z, zPasswordInput, zStoreId } from "../../lib/validate";

/**
 * As typed: trimmed and lower case, because `staff_users.username` is stored lower case. Bounded
 * only; a string that cannot be a username simply belongs to nobody and gets the same
 * `invalid_credentials` as a wrong password.
 */
const zUsername = z.string().trim().toLowerCase().min(1).max(64);

export const loginBody: z.ZodType<StaffLoginRequest> = z.strictObject({
  username: zUsername,
  password: zPasswordInput,
  storeId: zStoreId.optional(),
});

const changeShape = z.strictObject({
  currentPassword: zPasswordInput,
  newPassword: zPasswordInput,
});

const setupShape = z.strictObject({
  username: zUsername,
  // eight characters as issued; spaces and dashes are tolerated and stripped by `normaliseCode`
  setupCode: z.string().min(1).max(32),
  newPassword: zPasswordInput,
});

export type ChangePasswordBody = z.infer<typeof changeShape>;
export type SetupPasswordBody = z.infer<typeof setupShape>;

export function isSetupBody(body: StaffPasswordRequest): body is SetupPasswordBody {
  return "setupCode" in body;
}

/** With a `setupCode` or a `username` it is the first password; otherwise a change by somebody signed in. */
export const passwordBody: z.ZodType<StaffPasswordRequest> = oneShapeOf<StaffPasswordRequest>((raw) =>
  "setupCode" in raw || "username" in raw ? setupShape : changeShape,
);

export const setStoreBody: z.ZodType<SetStaffStoreRequest> = z.strictObject({ storeId: zStoreId });
