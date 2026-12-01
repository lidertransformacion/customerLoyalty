/**
 * What leaves the house in a comment. Before any comment goes to the model it passes through
 * here: email addresses, phone numbers, runs of six or more digits (a cedula, a card, an order
 * reference) and @handles are replaced by a neutral mark. Names are not looked up in our
 * database on purpose: the scrubber never reads the member list, so it can never send a name it
 * found there. What the member wrote is kept as written for the team; only the scrubbed copy
 * travels, and it is never stored.
 *
 * Pure and deterministic.
 */

export type Scrubbed = { text: string; removed: number };

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const URL = /\b(?:https?:\/\/|www\.)\S+/giu;
/** «@libertario_fan», «@juan.perez»: after a space, a bracket or the start, never inside a word (an email is gone by then). */
const HANDLE = /(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_.]{2,}/gu;
/** A phone as people write it: optional +, digits with spaces, dots, dashes or brackets, seven digits or more in all. */
const PHONE = /\+?\(?\d[\d\s().-]{5,}\d/g;
const LONG_DIGITS = /\d{6,}/g;

export function scrubComment(input: string): Scrubbed {
  let removed = 0;
  const mark = (label: string) => () => {
    removed += 1;
    return label;
  };
  let text = input.normalize("NFC");
  text = text.replace(EMAIL, mark("[correo]"));
  text = text.replace(URL, mark("[enlace]"));
  text = text.replace(HANDLE, (_match, before: string) => {
    removed += 1;
    return `${before}[usuario]`;
  });
  text = text.replace(PHONE, (match) => {
    const digits = match.replace(/\D/g, "").length;
    if (digits < 7) return match;
    removed += 1;
    return "[número]";
  });
  text = text.replace(LONG_DIGITS, mark("[número]"));
  return { text: text.replace(/\s+/g, " ").trim(), removed };
}
