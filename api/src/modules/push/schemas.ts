import {
  PUSH_PLATFORMS,
  PUSH_TOKEN_MAX_LENGTH,
  PUSH_TOKEN_PATTERN,
  type RegisterPushDeviceRequest,
  type UnregisterPushDeviceRequest,
} from "@/src/contract/api";

import { z } from "../../lib/validate";

/**
 * The token is an Expo push token and nothing else (`ExponentPushToken[…]` or `ExpoPushToken[…]`,
 * 20 to `PUSH_TOKEN_MAX_LENGTH` characters, the same check as the table's): any other value is
 * `400 validation_failed { token: "invalid" }` before any lookup.
 */
const zPushToken = z.string().min(20).max(PUSH_TOKEN_MAX_LENGTH).regex(PUSH_TOKEN_PATTERN);

export const registerBody: z.ZodType<RegisterPushDeviceRequest> = z.strictObject({
  token: zPushToken,
  platform: z.enum(PUSH_PLATFORMS),
  appVersion: z.string().regex(/^[A-Za-z0-9._+-]{1,40}$/).optional(),
});

export const unregisterBody: z.ZodType<UnregisterPushDeviceRequest> = z.strictObject({ token: zPushToken });
