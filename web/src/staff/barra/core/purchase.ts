import type { ErrorCode } from "@/src/contract/errors";
import type { RegisterPurchaseRequest } from "@/src/contract/api";
import { parseReceiptRef, RECEIPT_SEGMENT_DIGITS, TICKET_MAX_COP, TICKET_MIN_COP } from "@/src/data/rules";

/**
 * "Registrar compra" at the counter: the order number and the total, a confirmation that repeats
 * the person, the amount and the order, then the call. Pure: the screen holds a `PurchaseForm`
 * and moves it with these functions.
 *
 * The `Idempotency-Key` is made when the form opens (`openPurchase(api.newKey())`) and sent with
 * every try of that form, so a retry after a lost answer never registers the purchase twice.
 * A new key only comes with a new form.
 */

export type PurchaseStep = "edit" | "confirm" | "sending" | "done";

/**
 * - `required`: nothing typed;
 * - `invalid`: not an Odoo order reference (`00367-033-0118`: five, three and four digits);
 * - `cedula`: the number is the member's cedula, not the order (the server says so with
 *   `fields.receiptRef: "cedula"`; the page also suspects it before sending, see `receiptProblem`);
 * - `taken`: that receipt already earned cerezas.
 */
export type ReceiptProblem = "required" | "invalid" | "cedula" | "taken";
export type AmountProblem = "required" | "low" | "high";

export type PurchaseForm = {
  step: PurchaseStep;
  /** As the field shows it, already in the receipt's 5-3-4 shape (`formatReceiptTyping`). */
  receipt: string;
  /** Digits with a dot every three, as typed: `50.000`. */
  amount: string;
  key: string;
  problems: { receipt: ReceiptProblem | null; amount: AmountProblem | null };
  /** The last refusal, kept so the screen can say it under the button. */
  failure: { code: string } | null;
  /** The last four digits of the member's cedula, to catch the cedula typed as the order. */
  cedulaLast4: string | null;
};

/** The longest amount worth typing: seven digits already passes the counter's maximum. */
const AMOUNT_MAX_DIGITS = 7;
const RECEIPT_MAX_LENGTH = 40;
const RECEIPT_TOTAL_DIGITS = RECEIPT_SEGMENT_DIGITS.reduce((sum, digits) => sum + digits, 0);

export function openPurchase(key: string, member: { cedulaLast4?: string | null } = {}): PurchaseForm {
  return {
    step: "edit",
    receipt: "",
    amount: "",
    key,
    problems: { receipt: null, amount: null },
    failure: null,
    cedulaLast4: member.cedulaLast4 ?? null,
  };
}

/** `1234567` → `1.234.567`. */
export function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * What the amount field shows while the cashier types: every non-digit dropped, no leading zeros,
 * a dot every three digits. `50000`, `50.000` and `$ 50,000` all show `50.000`.
 */
export function formatAmountTyping(raw: string): string {
  const digits = raw.replace(/\D/g, "").replace(/^0+/, "").slice(0, AMOUNT_MAX_DIGITS);
  return groupThousands(digits);
}

/** The pesos in the field, or null when it is empty. */
export function parseAmount(shown: string): number | null {
  const digits = shown.replace(/\D/g, "");
  if (digits === "") return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

export function amountProblem(shown: string): AmountProblem | null {
  const value = parseAmount(shown);
  if (value === null || value === 0) return "required";
  if (value < TICKET_MIN_COP) return "low";
  if (value > TICKET_MAX_COP) return "high";
  return null;
}

/** `003670330118` → `00367-033-0118`: the digits cut 5-3-4, a hyphen only between two digits. */
function groupReceiptDigits(digits: string): string {
  const parts: string[] = [];
  let at = 0;
  for (const size of RECEIPT_SEGMENT_DIGITS) {
    const part = digits.slice(at, at + size);
    if (part) parts.push(part);
    at += size;
  }
  return parts.join("-");
}

/**
 * What the order field shows while the cashier types: the Odoo order reference in its printed
 * shape, `00367-033-0118`. Pure.
 * - digits alone are cut 5-3-4 as they come (`003670330118` → `00367-033-0118`), so a numeric
 *   keypad is enough and a hyphen is never typed by hand;
 * - segments the cashier separates with hyphens or spaces are kept (`367 33 118` → `367-33-118`);
 *   a segment longer than the receipt's (`00367-0330`) re-cuts all the digits 5-3-4;
 * - the word `Orden`, letters and signs are dropped; a pasted `Orden 00367-033-0118` keeps the number.
 */
export function formatReceiptTyping(raw: string): string {
  const kept = raw.replace(/orden/gi, " ").replace(/[^\d\s-]/g, "").replace(/^[\s-]+/, "");
  const digits = kept.replace(/\D/g, "");
  if (digits === "") return "";
  const parts = kept.split(/[\s-]+/);
  const separated = parts.length > 1;
  const fits =
    parts.length <= RECEIPT_SEGMENT_DIGITS.length && parts.every((part, index) => part.length <= (RECEIPT_SEGMENT_DIGITS[index] ?? 0));
  if (!separated || !fits) return groupReceiptDigits(digits.slice(0, RECEIPT_TOTAL_DIGITS));
  // a trailing separator stays as a hyphen, so the next digit starts the next segment
  return parts.join("-");
}

/**
 * Before sending: empty, not an order reference, or (likely) the member's cedula typed by mistake:
 * 6 to 10 digits that end like the cedula on screen. The server is the authority on the cedula
 * (`422 receipt_format_invalid` with `fields.receiptRef: "cedula"`); this only saves the round trip.
 */
export function receiptProblem(typed: string, cedulaLast4: string | null = null): ReceiptProblem | null {
  const text = typed.trim();
  if (text === "") return "required";
  const parts = parseReceiptRef(text);
  if (!parts) return "invalid";
  // as typed: a padded reference (`00367-033-0118`, twelve digits) is never a cedula
  const digits = parts.typedDigits;
  if (cedulaLast4 && /^\d{4}$/.test(cedulaLast4) && digits.length >= 6 && digits.length <= 10 && digits.endsWith(cedulaLast4)) {
    return "cedula";
  }
  return null;
}

/** Typing clears the problem of that field; the key never changes. */
export function typeReceipt(form: PurchaseForm, raw: string): PurchaseForm {
  if (form.step !== "edit") return form;
  return {
    ...form,
    receipt: formatReceiptTyping(raw.slice(0, RECEIPT_MAX_LENGTH)),
    problems: { ...form.problems, receipt: null },
    failure: null,
  };
}

export function typeAmount(form: PurchaseForm, raw: string): PurchaseForm {
  if (form.step !== "edit") return form;
  return { ...form, amount: formatAmountTyping(raw), problems: { ...form.problems, amount: null }, failure: null };
}

/** "Seguir": to the confirmation, or back to the fields with what is wrong. */
export function review(form: PurchaseForm): PurchaseForm {
  if (form.step !== "edit") return form;
  const problems = { receipt: receiptProblem(form.receipt, form.cedulaLast4), amount: amountProblem(form.amount) };
  if (problems.receipt || problems.amount) return { ...form, problems };
  return { ...form, step: "confirm", problems, failure: null };
}

/** "Corregir": back to the fields. Same key. */
export function backToEdit(form: PurchaseForm): PurchaseForm {
  if (form.step !== "confirm") return form;
  return { ...form, step: "edit", failure: null };
}

/** The body of `counter.registerPurchase`, or null when the form is not ready to send. */
export function purchaseRequest(form: PurchaseForm, memberRef: string): RegisterPurchaseRequest | null {
  const amountCop = parseAmount(form.amount);
  if (amountCop === null || receiptProblem(form.receipt, form.cedulaLast4) || amountProblem(form.amount)) return null;
  return { memberRef, receiptRef: form.receipt.trim(), amountCop };
}

export function startSending(form: PurchaseForm): PurchaseForm {
  if (form.step !== "confirm") return form;
  return { ...form, step: "sending", failure: null };
}

/**
 * The call failed. A refusal about the receipt or the amount goes back to the fields, with the
 * problem on the field it is about; anything else (no connection, the daily limit, the session)
 * stays on the confirmation with the same key, so "Intentar de nuevo" sends the very same purchase.
 */
export function failed(form: PurchaseForm, code: string, fields: Record<string, string> = {}): PurchaseForm {
  if (form.step !== "sending") return form;
  const known = code as ErrorCode;
  if (known === "receipt_format_invalid") {
    const receipt: ReceiptProblem = fields.receiptRef === "cedula" ? "cedula" : "invalid";
    return { ...form, step: "edit", problems: { ...form.problems, receipt }, failure: { code } };
  }
  if (known === "receipt_already_registered") {
    return { ...form, step: "edit", problems: { ...form.problems, receipt: "taken" }, failure: { code } };
  }
  if (known === "amount_out_of_range") {
    return { ...form, step: "edit", problems: { ...form.problems, amount: amountProblem(form.amount) ?? "high" }, failure: { code } };
  }
  return { ...form, step: "confirm", failure: { code } };
}

/** Whether a refusal is already said on a field (so the sheet does not say it twice). */
export function refusalOnField(form: PurchaseForm): boolean {
  return form.step === "edit" && form.failure !== null && (form.problems.receipt !== null || form.problems.amount !== null);
}

export function succeeded(form: PurchaseForm): PurchaseForm {
  if (form.step !== "sending") return form;
  return { ...form, step: "done", failure: null };
}
