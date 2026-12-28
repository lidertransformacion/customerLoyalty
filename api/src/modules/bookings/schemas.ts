import { BOOKING_KINDS, type CreateBookingRequest } from "@/src/contract/api";
import { BOOKING_MAX_PEOPLE } from "@/src/data/rules";

import { z, zStoreId, zUuid } from "../../lib/validate";

/** Shapes only. The limits are the shared ones (`BOOKING_*` in `src/data/rules.ts`). */

export const createBookingBody: z.ZodType<CreateBookingRequest> = z.strictObject({
  storeId: zStoreId,
  kind: z.enum(BOOKING_KINDS),
  people: z.number().int().min(1).max(BOOKING_MAX_PEOPLE),
});

export const idParam = z.strictObject({ id: zUuid });
