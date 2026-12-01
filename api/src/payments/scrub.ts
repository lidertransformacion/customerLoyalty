/**
 * What a provider sent, made safe to keep in `payment_events.payload`: no secret, no signature,
 * no personal data. A key that names one is dropped with its whole value; a string that looks
 * like an email is blanked wherever it is; depth, keys and string lengths are capped.
 *
 * The normalised facts (status, provider id, amount) are stored in columns of their own; the
 * payload is for support reading what happened, so losing a field here costs little.
 */

const DROPPED_KEY =
  /(email|e_mail|mail|phone|legal_id|document|cedula|full_?name|first_?name|last_?name|^name$|customer_data|address|shipping|billing|card|pan$|cvc|cvv|expir|token|secret|signature|checksum|password|authorization|key$|^ip$|ip_address|browser|device|user_agent|reference_(one|two|three)|async_payment_url|payment_link|redirect)/i;

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const MAX_DEPTH = 6;
const MAX_KEYS = 60;
const MAX_STRING = 200;

export function scrubPayload(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return EMAIL.test(value) ? "[redacted]" : value.slice(0, MAX_STRING);
  if (depth >= MAX_DEPTH) return "[deep]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrubPayload(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
      if (DROPPED_KEY.test(key)) continue;
      out[key] = scrubPayload(item, depth + 1);
    }
    return out;
  }
  return null;
}
