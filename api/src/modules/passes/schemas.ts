import type { ApplePassDeviceParams, ApplePassLogRequest, ApplePassRegistrationRequest } from "@/src/contract/api";

import { z } from "../../lib/validate";

/**
 * Apple Wallet's calls, as its documentation spells them. Bounded: nothing huge is read, and a
 * value that is not one of these shapes is `400 validation_failed` before any lookup.
 */

const zDeviceId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/);
const zPassTypeId = z.string().regex(/^pass\.[A-Za-z0-9][A-Za-z0-9.-]{1,120}$/);
const zSerial = z.string().regex(/^[A-Z2-7]{16}$/);

export const deviceParams: z.ZodType<ApplePassDeviceParams> = z.strictObject({ deviceId: zDeviceId, passTypeId: zPassTypeId, serial: zSerial });

export const serialsParams: z.ZodType<{ deviceId: string; passTypeId: string }> = z.strictObject({ deviceId: zDeviceId, passTypeId: zPassTypeId });

/** The tag this server handed out as `lastUpdated`: microseconds since the epoch. */
export const serialsQuery: z.ZodType<{ passesUpdatedSince?: string }> = z.strictObject({
  passesUpdatedSince: z.string().regex(/^\d{1,20}$/).optional(),
});

export const latestParams: z.ZodType<{ passTypeId: string; serial: string }> = z.strictObject({ passTypeId: zPassTypeId, serial: zSerial });

export const registrationBody: z.ZodType<ApplePassRegistrationRequest> = z.object({
  pushToken: z.string().regex(/^[A-Za-z0-9]{1,256}$/),
});

export const heroParams: z.ZodType<{ version: string; name: string }> = z.strictObject({
  version: z.string().regex(/^[0-9a-f]{12}$/),
  name: z.string().regex(/^[a-z]{1,16}-\d{1,2}\.png$/),
});

export const logBody: z.ZodType<ApplePassLogRequest> = z.object({
  logs: z.array(z.string().max(2000)).max(100),
});
