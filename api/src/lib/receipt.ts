import { normaliseCedula, normaliseReceiptRef, parseReceiptRef, type ReceiptParts } from "@/src/data/rules";

import { cedulaHmac } from "./cedula";
import { apiError } from "./errors";

/**
 * The receipt reference a cashier types or scans, in its one stored spelling.
 *
 * The rule itself lives in `src/data/rules.ts` (`parseReceiptRef`), so the counter page and the
 * server agree: the Odoo order reference `[Orden] NNNNN-NNN-NNNN` (segments of up to 5, 3 and 4
 * digits), stored zero padded to 5-3-4. Without one spelling the unique index `purchases_receipt_uq`
 * stops nothing: `00367-033-0118`, `367-33-118` and `00367-0033-00118` would each earn once.
 *
 * Nothing that failed these checks is stored or audited: not as `receipt_ref`, not as `receipt_raw`.
 */

/** The parsed reference, or `422 receipt_format_invalid` (`fields[field]: "invalid"`). */
export function requireReceipt(input: string, field = "receiptRef"): ReceiptParts {
  const parts = parseReceiptRef(input);
  if (!parts) throw apiError("receipt_format_invalid", { fields: { [field]: "invalid" } });
  return parts;
}

/** The normalised reference, or `422 receipt_format_invalid` on the given field. */
export function requireReceiptRef(input: string, field = "receiptRef"): string {
  return requireReceipt(input, field).reference;
}

/**
 * `422 receipt_format_invalid` (`fields[field]: "cedula"`) when the digits of the reference, as
 * typed or as padded, are the member's cedula: a document number typed in the wrong box must not be
 * kept in clear on the purchase, in the audit log or in a list.
 */
export function assertReceiptIsNotCedula(key: Buffer, parts: ReceiptParts, member: { cedula_hmac: Buffer | null }, field = "receiptRef"): void {
  // an account without a cedula (0016) has no number to type in the wrong box
  if (member.cedula_hmac === null) return;
  for (const candidate of [parts.typedDigits, parts.reference]) {
    const digits = normaliseCedula(candidate);
    if (!digits) continue;
    const hmac = cedulaHmac(key, digits);
    if (hmac.length === member.cedula_hmac.length && hmac.equals(member.cedula_hmac)) {
      throw apiError("receipt_format_invalid", { fields: { [field]: "cedula" } });
    }
  }
}

/** What is kept beside the reference for the hand check against Odoo: as typed, trimmed and bounded. */
export function receiptRaw(input: string): string {
  return input.trim().replace(/\s+/g, " ").slice(0, 64);
}

export { normaliseReceiptRef, parseReceiptRef };
