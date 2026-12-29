import {
  ORDER_MODES,
  ORDER_PAYMENTS,
  ORDER_STAFF_CANCEL_REASONS,
  PRINTER_PAPERS,
  type CancelOrderRequest,
  type CreateOrderRequest,
  type OrderPaymentSandboxRequest,
  type OrdersBoardQuery,
  type PrintOrderRequest,
  type SetStorePrinterRequest,
} from "@/src/contract/api";
import {
  ORDER_CANCEL_NOTE_MAX_LENGTH,
  ORDER_ITEM_ID_PATTERN,
  ORDER_ITEM_NAME_MAX_LENGTH,
  ORDER_ITEM_SIZE_MAX_LENGTH,
  ORDER_MAX_LINES,
  ORDER_MAX_QUANTITY,
  ORDER_MAX_TABLE,
  ORDER_NOTE_MAX_LENGTH,
  ORDER_PICKUP_MINUTES,
  ORDER_UNIT_PRICE_MAX_COP,
} from "@/src/data/rules";

import { z, zStoreId, zUuid } from "../../lib/validate";

/**
 * Shapes only. The limits are the shared ones (`ORDER_*` in `src/data/rules.ts`), so the phone's form
 * and the server read them the same way. A name or a note is one line of plain text: spaces are
 * collapsed, and a control character (which would break the printed ticket) is refused.
 */

// eslint-disable-next-line no-control-regex
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]");

function line(max: number) {
  return z
    .string()
    .max(max * 4)
    .refine((value) => !CONTROL.test(value.replace(/[\t\n\r]/g, " ")), { message: "invalid" })
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().max(max));
}

/** An optional line of text: empty or blank is the same as absent (null). */
function optionalLine(max: number) {
  return line(max)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null));
}

const zLine = z.strictObject({
  itemId: z.string().regex(ORDER_ITEM_ID_PATTERN),
  name: line(ORDER_ITEM_NAME_MAX_LENGTH).pipe(z.string().min(1)),
  size: optionalLine(ORDER_ITEM_SIZE_MAX_LENGTH),
  quantity: z.number().int().min(1).max(ORDER_MAX_QUANTITY),
  unitPriceCop: z.number().int().min(0).max(ORDER_UNIT_PRICE_MAX_COP),
  note: optionalLine(ORDER_NOTE_MAX_LENGTH),
});

export const createOrderBody: z.ZodType<CreateOrderRequest> = z.strictObject({
  storeId: zStoreId,
  mode: z.enum(ORDER_MODES),
  table: z.number().int().min(1).max(ORDER_MAX_TABLE).nullable().optional(),
  // one of the offered times or `invalid`; whether the mode wants it is the handler's (`required`, `not_allowed`)
  pickupInMinutes: z
    .number()
    .int()
    .refine((value) => (ORDER_PICKUP_MINUTES as readonly number[]).includes(value), { message: "invalid" })
    .nullable()
    .optional(),
  // schema 18: left out means at the till, as every order before it
  payment: z.enum(ORDER_PAYMENTS).optional(),
  lines: z.array(zLine).min(1).max(ORDER_MAX_LINES),
});

export const payOrderSandboxBody: z.ZodType<OrderPaymentSandboxRequest> = z.strictObject({ outcome: z.enum(["approved", "declined"]) });

export const boardQuery: z.ZodType<OrdersBoardQuery> = z.strictObject({ range: z.enum(["today", "week"]).optional() });

export const idParam = z.strictObject({ id: zUuid });

export const cancelOrderBody: z.ZodType<CancelOrderRequest> = z.strictObject({
  reason: z.enum(ORDER_STAFF_CANCEL_REASONS),
  note: line(ORDER_CANCEL_NOTE_MAX_LENGTH).optional(),
});

export const printOrderBody: z.ZodType<PrintOrderRequest> = z.strictObject({ kind: z.enum(["auto", "manual", "failed"]) });

export const setPrinterBody: z.ZodType<SetStorePrinterRequest> = z.strictObject({
  ip: z.string().max(200).nullable(),
  paper: z.enum(PRINTER_PAPERS),
});
