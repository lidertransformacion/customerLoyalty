import type {
  CampaignEventInput,
  CampaignEventType,
  ClientEvent,
  MemberEventInput,
  MemberEventType,
} from "@/src/contract/api";

/**
 * What the app tells the house about how it is used (`POST /me/events`), and how it is batched.
 *
 * Two kinds travel together:
 * - usage events (a screen opened, a piece looked at, the code shown at the counter). They are
 *   only ever queued for a member who gave the personalisation consent, while the server's
 *   `events_capture` switch is on. Withdrawing the consent empties the queue.
 * - campaign events (a message of the house was shown, tapped or closed). Always sent: the cap
 *   on how often a message appears is counted from them.
 *
 * Nothing personal can ride along. An event is a name, a place in the app and ids of the house's
 * own things. Anything that is not a short identifier (a sentence, an email, a number the length
 * of a cedula or a phone) is dropped here before it is queued, the same test the server applies.
 * Pure: ids and times are handed in.
 */

/** The contract: at most 50 events per request. */
export const BATCH_MAX = 50;

/** Send without waiting for the timer once this many are waiting. */
export const SEND_AT = 20;

/** What is kept while the network is away. Older usage events go first; campaign events are never dropped for room. */
export const QUEUE_MAX = 200;

/** How long events wait for company before they are sent. */
export const FLUSH_AFTER_MS = 15_000;

const SURFACE_MAX = 80;
const ITEM_ID_MAX = 80;
const SECTION_MAX = 40;
const STORE_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const IDENTIFIER = /^[A-Za-z0-9_:./-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A short identifier of the house's own, or null. No spaces (so no sentence), no `@` (so no
 * email), and no run of six digits or more (so no cedula and no phone).
 */
export function safeIdentifier(value: unknown, max: number): string | null {
  if (typeof value !== "string" || value.length < 1 || value.length > max) return null;
  if (!IDENTIFIER.test(value)) return null;
  if (/\d{6,}/.test(value)) return null;
  // a cedula written with its dots: 1.032.456.789
  if (/\d{1,3}(?:\.\d{3}){1,}/.test(value)) return null;
  return value;
}

/**
 * Where in the app, without what is particular to the visit: `/item/fil-paz-12` is the surface
 * `/item` and the item `fil-paz-12`; a query string never travels.
 */
export function surfaceOf(pathname: string): { surface: string | null; itemId: string | null } {
  const path = (pathname.split(/[?#]/)[0] ?? "").replace(/\/+$/, "") || "/";
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "item") {
    return { surface: "/item", itemId: safeIdentifier(parts[1], ITEM_ID_MAX) };
  }
  const first = parts[0] ? `/${parts[0]}` : "/";
  return { surface: safeIdentifier(first, SURFACE_MAX), itemId: null };
}

export type UsageInput = {
  type: MemberEventType;
  surface?: string | null;
  itemId?: string | null;
  section?: string | null;
  storeId?: string | null;
  /** Counts and yes/no only, under keys of the app's own (never a word the member typed). */
  props?: Record<string, number | boolean>;
};

const PROP_KEY = /^[a-z][a-zA-Z0-9]{0,30}$/;
/** Below the six digits where a number starts to look like a cedula; the server applies the same limit. */
const PROP_NUMBER_MAX = 99_999;

/** A usage event ready to queue. A field that is not a clean identifier is left out; the event still goes. */
export function usageEvent(input: UsageInput, id: string, at: string): MemberEventInput | null {
  if (!UUID.test(id)) return null;
  const event: MemberEventInput = { id, type: input.type, at };
  const surface = safeIdentifier(input.surface, SURFACE_MAX);
  if (surface) event.surface = surface;
  const itemId = safeIdentifier(input.itemId, ITEM_ID_MAX);
  if (itemId) event.itemId = itemId;
  const section = safeIdentifier(input.section, SECTION_MAX);
  if (section) event.section = section;
  if (typeof input.storeId === "string" && STORE_ID.test(input.storeId)) event.storeId = input.storeId;
  const props = Object.entries(input.props ?? {}).filter(
    ([key, value]) => PROP_KEY.test(key) && (typeof value === "boolean" || (typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= PROP_NUMBER_MAX)),
  );
  if (props.length > 0) event.props = Object.fromEntries(props.slice(0, 10));
  return event;
}

export function campaignEvent(type: CampaignEventType, campaignId: string, id: string, at: string): CampaignEventInput | null {
  if (!UUID.test(id) || !UUID.test(campaignId)) return null;
  return { id, type, at, campaignId };
}

export type EventQueue = {
  usage: MemberEventInput[];
  campaign: CampaignEventInput[];
};

export const EMPTY_QUEUE: EventQueue = { usage: [], campaign: [] };

export function queueSize(queue: EventQueue): number {
  return queue.usage.length + queue.campaign.length;
}

/** Whether usage may be captured at all: the server's switch and the member's own consent, both. */
export function mayCapture(captureOn: boolean, personalisationGranted: boolean): boolean {
  return captureOn && personalisationGranted;
}

export function enqueueUsage(queue: EventQueue, event: MemberEventInput | null, allowed: boolean): EventQueue {
  if (!allowed || !event) return queue;
  const room = Math.max(0, QUEUE_MAX - queue.campaign.length);
  const usage = [...queue.usage, event];
  return { usage: usage.slice(Math.max(0, usage.length - room)), campaign: queue.campaign };
}

export function enqueueCampaign(queue: EventQueue, event: CampaignEventInput | null): EventQueue {
  if (!event) return queue;
  const campaign = [...queue.campaign, event].slice(-QUEUE_MAX);
  const room = Math.max(0, QUEUE_MAX - campaign.length);
  return { usage: queue.usage.slice(Math.max(0, queue.usage.length - room)), campaign };
}

/** The member withdrew the consent, or the house switched capture off: what was waiting is forgotten. */
export function dropUsage(queue: EventQueue): EventQueue {
  return queue.usage.length === 0 ? queue : { usage: [], campaign: queue.campaign };
}

/** The next request: campaign events first, then usage, oldest first, at most `BATCH_MAX`. */
export function takeBatch(queue: EventQueue): { batch: ClientEvent[]; rest: EventQueue } {
  const campaign = queue.campaign.slice(0, BATCH_MAX);
  const usage = queue.usage.slice(0, BATCH_MAX - campaign.length);
  return {
    batch: [...campaign, ...usage],
    rest: { usage: queue.usage.slice(usage.length), campaign: queue.campaign.slice(campaign.length) },
  };
}

function isCampaign(event: ClientEvent): event is CampaignEventInput {
  return "campaignId" in event;
}

/**
 * A batch that never got an answer goes back to the front of the line, to be tried again.
 * Usage events only return while capture is still allowed.
 */
export function putBack(queue: EventQueue, batch: readonly ClientEvent[], allowed: boolean): EventQueue {
  const campaign = [...batch.filter(isCampaign), ...queue.campaign].slice(-QUEUE_MAX);
  const room = Math.max(0, QUEUE_MAX - campaign.length);
  const usage = allowed ? [...batch.filter((event): event is MemberEventInput => !isCampaign(event)), ...queue.usage] : queue.usage;
  return { usage: usage.slice(Math.max(0, usage.length - room)), campaign };
}

/**
 * What to do with a batch after the server answered:
 * - taken in: forget it;
 * - no answer, or the house is busy: try it again later;
 * - refused (malformed, too large, signed out): forget it. Events never fail the app and a
 *   refused batch is never sent twice.
 */
export function batchFate(result: { ok: true } | { ok: false; code: string }): "done" | "retry" | "drop" {
  if (result.ok) return "done";
  if (result.code === "network" || result.code === "timeout" || result.code === "unavailable" || result.code === "rate_limited") return "retry";
  return "drop";
}
