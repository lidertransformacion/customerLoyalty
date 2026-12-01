/**
 * Dates for the management forms: what an admin types (a day, or a day and an hour) against the
 * instants the API speaks (ISO-8601 UTC). Every store is in Bogotá (`BUSINESS_TZ`), which has no
 * daylight saving, so a typed day is read in that zone whatever the laptop's own zone is.
 *
 * Pure: no clock is read here; "now" always comes in as an argument.
 */

export const BUSINESS_TZ = "America/Bogota";

/** Colombia has kept UTC−5 all year since 1993. */
const OFFSET = "-05:00";

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** `YYYY-MM-DD` that names a real calendar day. */
export function isDateKey(value: string): boolean {
  const match = DATE_KEY.exec(value);
  if (!match) return false;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
}

/** The first instant of that day in Bogotá. */
export function dayStartIso(dateKey: string): string | null {
  if (!isDateKey(dateKey)) return null;
  return new Date(`${dateKey}T00:00:00.000${OFFSET}`).toISOString();
}

/** The last millisecond of that day in Bogotá: an invite "valid until 31 Dec" works all of the 31st. */
export function dayEndIso(dateKey: string): string | null {
  if (!isDateKey(dateKey)) return null;
  return new Date(`${dateKey}T23:59:59.999${OFFSET}`).toISOString();
}

/** `YYYY-MM-DDTHH:mm` as typed in a Bogotá clock, to an instant. */
export function localDateTimeIso(value: string): string | null {
  const match = DATE_TIME.exec(value);
  if (!match) return null;
  const [, y, m, d, hh, mm] = match;
  if (!isDateKey(`${y}-${m}-${d}`) || Number(hh) > 23 || Number(mm) > 59) return null;
  return new Date(`${y}-${m}-${d}T${hh}:${mm}:00.000${OFFSET}`).toISOString();
}

type Parts = { dateKey: string; time: string };

/** An instant read on a Bogotá clock: its day (`YYYY-MM-DD`) and its hour (`HH:mm`). */
export function bogotaParts(iso: string): Parts | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() - 5 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    dateKey: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
  };
}

/** The Bogotá day of an instant, for a date field's value; empty when there is none. */
export function dateKeyOf(iso: string | null | undefined): string {
  if (!iso) return "";
  return bogotaParts(iso)?.dateKey ?? "";
}

/** `YYYY-MM-DDTHH:mm` on a Bogotá clock, for a date-and-time field's value. */
export function localDateTimeOf(iso: string | null | undefined): string {
  if (!iso) return "";
  const parts = bogotaParts(iso);
  return parts ? `${parts.dateKey}T${parts.time}` : "";
}
