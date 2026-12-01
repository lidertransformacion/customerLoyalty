/**
 * Time is injected, not read: handlers take `now` from the request context (`app.clock`),
 * so a test can stand at any instant.
 */
export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/**
 * The zone a business date is read in when no store says otherwise: every house of the pilot is in
 * Bogotá. Exported because a summary has to name it inside SQL (`timezone('America/Bogota', at)`)
 * and must land on the same date `businessDate()` gives.
 */
export const BUSINESS_TZ = "America/Bogota";

/**
 * The store's local calendar date (`YYYY-MM-DD`) at an instant: the business date a purchase
 * belongs to, the day the "three purchases per member" limit counts, the day a lead may still reverse.
 */
export function businessDate(at: Date, timeZone: string = BUSINESS_TZ): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function addSeconds(at: Date, seconds: number): Date {
  return new Date(at.getTime() + seconds * 1000);
}

export function addMinutes(at: Date, minutes: number): Date {
  return addSeconds(at, minutes * 60);
}

export function addHours(at: Date, hours: number): Date {
  return addSeconds(at, hours * 3600);
}

export function addDays(at: Date, days: number): Date {
  return addSeconds(at, days * 86_400);
}

/** How far the zone's wall clock is ahead of UTC at an instant, in milliseconds (Bogotá: -5 h). */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? "0");
  const wall = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a business date starts in the store's zone (local midnight). */
export function startOfBusinessDate(date: string, timeZone: string = BUSINESS_TZ): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error(`Not a business date: ${date}`);
  const wall = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // The offset depends on the instant, which depends on the offset: two passes give two guesses
  // that differ only on a day the clocks change. Where the change is at midnight itself (Chile)
  // 00:00 does not exist and the day starts at 01:00, hence the third guess. The start is the
  // first instant that reads as this date with the instant before it reading as another.
  const first = wall - zoneOffsetMs(new Date(wall), timeZone);
  const second = wall - zoneOffsetMs(new Date(first), timeZone);
  for (const guess of [Math.min(first, second), Math.max(first, second), Math.max(first, second) + 3_600_000]) {
    if (businessDate(new Date(guess), timeZone) === date && businessDate(new Date(guess - 1), timeZone) !== date) return new Date(guess);
  }
  return new Date(second);
}

/** The instant a business date ends: the next local midnight. A lead may reverse until then. */
export function endOfBusinessDate(date: string, timeZone: string = BUSINESS_TZ): Date {
  const start = startOfBusinessDate(date, timeZone);
  // 36 hours on is always inside the next calendar day, whatever the zone does at night
  return startOfBusinessDate(businessDate(new Date(start.getTime() + 36 * 3_600_000), timeZone), timeZone);
}
