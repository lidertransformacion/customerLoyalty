import {
  CAMPAIGN_EVENT_TYPES,
  MEMBER_EVENT_TYPES,
  type CampaignEventInput,
  type ClientEvent,
  type EventsRequest,
} from "@/src/contract/api";

import { looksLikeCedula } from "../../lib/audit";
import { z, zIsoDateTime, zStoreId, zUuid } from "../../lib/validate";

/**
 * What a phone may send to `POST /me/events`, and nothing else.
 *
 * The intake is strict on purpose. The events are written by our own app, so anything that does
 * not fit is a bug to find in development, not something to store and clean later:
 * - at most `EVENTS_MAX` events (the contract's 50) in a body the app already caps at 64 KB;
 * - only the event names of the contract; an unknown name refuses the batch;
 * - unknown keys are refused, so a field nobody reviewed cannot ride along;
 * - no free text. Every string is a short identifier (letters, digits and `_ - . : /`): no
 *   spaces, so no sentence a member typed, no `@`, so no email. A value that carries a number the
 *   length of a cedula or a phone is refused, as is a number that large, and so is a `props` key
 *   named after something personal or typed (`email`, `name`, `query`…).
 *
 * The refusal names the field and never repeats the value.
 */

/** The contract: "At most 50 per request." */
export const EVENTS_MAX = 50;

export const SURFACE_MAX = 80;
export const ITEM_ID_MAX = 80;
export const SECTION_MAX = 40;
export const PROPS_MAX_KEYS = 10;
export const PROP_KEY_MAX = 40;
export const PROP_STRING_MAX = 64;
/** Below the six digits where a number starts to look like a cedula. */
export const PROP_NUMBER_MAX = 99_999;

const IDENTIFIER = /^[A-Za-z0-9_:./-]+$/;
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** A run of six or more digits, or a cedula with its dots: an id of ours (a UUID) is spared. */
function carriesPersonalNumber(value: string): boolean {
  const rest = value.replace(UUIDS, "");
  return /\d{6,}/.test(rest) || looksLikeCedula(rest);
}

function identifier(max: number) {
  return z
    .string()
    .min(1)
    .max(max)
    .regex(IDENTIFIER)
    .refine((value) => !carriesPersonalNumber(value));
}

const PROP_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/** Words that announce a personal value or something the member typed, as one word of a key (`searchTerm`, `user_email`). */
const PERSONAL_WORDS: ReadonlySet<string> = new Set([
  "cedula", "document", "documento", "password", "clave", "secret", "token",
  "email", "mail", "correo", "phone", "celular", "telefono", "whatsapp", "address", "direccion",
  "name", "nombre", "query", "q", "term", "text", "texto", "comment", "comentario", "message", "mensaje",
]);

function namesSomethingPersonal(key: string): boolean {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split("_");
  return words.some((word) => PERSONAL_WORDS.has(word));
}

function isSafeProp(key: string, value: unknown): boolean {
  if (key.length < 1 || key.length > PROP_KEY_MAX || !PROP_KEY.test(key) || namesSomethingPersonal(key)) return false;
  if (typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && Math.abs(value) <= PROP_NUMBER_MAX;
  return typeof value === "string" && value.length >= 1 && value.length <= PROP_STRING_MAX && IDENTIFIER.test(value) && !carriesPersonalNumber(value);
}

/**
 * Small flat extras. Judged as a whole and by hand: a bad key or value is reported as
 * `events.N.props`, without the key, because a key is typed by the sender and an error body
 * must not hand a personal value back, whatever the key was called.
 */
const props = z.custom<Record<string, string | number | boolean>>((value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= PROPS_MAX_KEYS && entries.every(([key, inner]) => isSafeProp(key, inner));
});

const base = { id: zUuid, at: zIsoDateTime };

const memberEvent = z.strictObject({
  ...base,
  type: z.enum(MEMBER_EVENT_TYPES),
  surface: identifier(SURFACE_MAX).optional(),
  itemId: identifier(ITEM_ID_MAX).optional(),
  section: identifier(SECTION_MAX).optional(),
  storeId: zStoreId.optional(),
  props: props.optional(),
});

const campaignEvent = z.strictObject({
  ...base,
  type: z.enum(CAMPAIGN_EVENT_TYPES),
  campaignId: zUuid,
});

/** The name decides the shape. An unknown name is refused as `events.N.type`. */
const clientEvent: z.ZodType<ClientEvent> = z.discriminatedUnion("type", [memberEvent, campaignEvent]);

const CAMPAIGN_TYPES: ReadonlySet<string> = new Set(CAMPAIGN_EVENT_TYPES);

export const eventsRequest: z.ZodType<EventsRequest> = z.strictObject({
  events: z.array(clientEvent).max(EVENTS_MAX),
});

export function isCampaignEvent(event: ClientEvent): event is CampaignEventInput {
  return CAMPAIGN_TYPES.has(event.type);
}
