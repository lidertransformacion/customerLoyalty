import type { ClientEvent } from "@/src/contract/api";
import { describe, expect, it } from "vitest";

import {
  BATCH_MAX,
  batchFate,
  campaignEvent,
  dropUsage,
  EMPTY_QUEUE,
  enqueueCampaign,
  enqueueUsage,
  mayCapture,
  putBack,
  QUEUE_MAX,
  queueSize,
  safeIdentifier,
  surfaceOf,
  takeBatch,
  usageEvent,
  type EventQueue,
} from "./events";

const AT = "2026-11-30T15:00:00.000Z";

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const CAMPAIGN = "11111111-1111-4111-8111-111111111111";

function usage(n: number) {
  return usageEvent({ type: "screen_view", surface: "/home" }, id(n), AT);
}

function fill(count: number, from = 0): EventQueue {
  let queue = EMPTY_QUEUE;
  for (let i = 0; i < count; i += 1) queue = enqueueUsage(queue, usage(from + i), true);
  return queue;
}

describe("nothing personal rides along", () => {
  it("lets the house's own identifiers through", () => {
    for (const value of ["/home", "/item", "fil-paz-12", "paz-340", "today", "counter", "calle-93", "a.b:c/d_e-f"]) expect(safeIdentifier(value, 80)).toBe(value);
  });

  it("drops a sentence, an email, a cedula, a phone and anything too long", () => {
    for (const value of ["café con leche", "ana@example.com", "1032456789", "3001234567", "cc-1032456789", "1.032.456.789", "", "x".repeat(81)]) expect(safeIdentifier(value, 80)).toBeNull();
    expect(safeIdentifier(1032456789, 80)).toBeNull();
    expect(safeIdentifier(undefined, 80)).toBeNull();
  });

  it("reads a screen from the path, without the query and without what is particular to the visit", () => {
    expect(surfaceOf("/home")).toEqual({ surface: "/home", itemId: null });
    expect(surfaceOf("/")).toEqual({ surface: "/", itemId: null });
    expect(surfaceOf("/item/fil-paz-12")).toEqual({ surface: "/item", itemId: "fil-paz-12" });
    expect(surfaceOf("/menu?sede=zona-g&mesa=4")).toEqual({ surface: "/menu", itemId: null });
    expect(surfaceOf("/settings/")).toEqual({ surface: "/settings", itemId: null });
  });

  it("builds a usage event with only clean fields; a dirty field is left out, the event still goes", () => {
    expect(usageEvent({ type: "item_view", surface: "/item", itemId: "fil-paz-12", storeId: "calle-93" }, id(1), AT)).toEqual({
      id: id(1),
      type: "item_view",
      at: AT,
      surface: "/item",
      itemId: "fil-paz-12",
      storeId: "calle-93",
    });
    const dirty = usageEvent({ type: "search", surface: "/menu", section: "capuchino con canela", itemId: "1032456789", storeId: "Calle 93" }, id(2), AT);
    expect(dirty).toEqual({ id: id(2), type: "search", at: AT, surface: "/menu" });
  });

  it("an event never carries free text or extra properties", () => {
    const event = usageEvent({ type: "screen_view", surface: "/home" }, id(3), AT);
    expect(Object.keys(event ?? {}).sort()).toEqual(["at", "id", "surface", "type"]);
  });

  it("needs a real id, and a campaign event a real campaign", () => {
    expect(usageEvent({ type: "app_open" }, "not-a-uuid", AT)).toBeNull();
    expect(campaignEvent("campaign_shown", CAMPAIGN, id(4), AT)).toEqual({ id: id(4), type: "campaign_shown", at: AT, campaignId: CAMPAIGN });
    expect(campaignEvent("campaign_shown", "1032456789", id(4), AT)).toBeNull();
  });
});

describe("only with the member's consent", () => {
  it("captures only when the house's switch is on and the member said yes", () => {
    expect(mayCapture(true, true)).toBe(true);
    expect(mayCapture(true, false)).toBe(false);
    expect(mayCapture(false, true)).toBe(false);
  });

  it("queues nothing without it", () => {
    expect(enqueueUsage(EMPTY_QUEUE, usage(1), false)).toBe(EMPTY_QUEUE);
    expect(enqueueUsage(EMPTY_QUEUE, null, true)).toBe(EMPTY_QUEUE);
  });

  it("forgets what was waiting when the consent is withdrawn, but not what the house needs to count", () => {
    let queue = fill(3);
    queue = enqueueCampaign(queue, campaignEvent("campaign_shown", CAMPAIGN, id(100), AT));
    const after = dropUsage(queue);
    expect(after.usage).toEqual([]);
    expect(after.campaign).toHaveLength(1);
  });

  it("campaign events are queued whatever the consent says", () => {
    const queue = enqueueCampaign(EMPTY_QUEUE, campaignEvent("campaign_dismissed", CAMPAIGN, id(5), AT));
    expect(queueSize(queue)).toBe(1);
  });
});

describe("batches", () => {
  it("sends at most 50 at a time, campaign events first, oldest first", () => {
    let queue = fill(60);
    queue = enqueueCampaign(queue, campaignEvent("campaign_shown", CAMPAIGN, id(900), AT));
    const { batch, rest } = takeBatch(queue);
    expect(batch).toHaveLength(BATCH_MAX);
    expect(batch[0]).toMatchObject({ type: "campaign_shown" });
    expect(batch[1]).toMatchObject({ id: id(0) });
    expect(rest.campaign).toEqual([]);
    expect(rest.usage).toHaveLength(11);
    expect(rest.usage[0]).toMatchObject({ id: id(49) });
  });

  it("an empty queue gives an empty batch", () => {
    expect(takeBatch(EMPTY_QUEUE)).toEqual({ batch: [], rest: EMPTY_QUEUE });
  });

  it("keeps a bounded line while the network is away: the oldest usage events go first", () => {
    const queue = fill(QUEUE_MAX + 25);
    expect(queueSize(queue)).toBe(QUEUE_MAX);
    expect(queue.usage[0]).toMatchObject({ id: id(25) });
  });

  it("never drops a campaign event to make room for usage", () => {
    let queue = fill(QUEUE_MAX);
    queue = enqueueCampaign(queue, campaignEvent("campaign_tapped", CAMPAIGN, id(901), AT));
    expect(queue.campaign).toHaveLength(1);
    expect(queueSize(queue)).toBe(QUEUE_MAX);
  });

  it("a batch that got no answer goes back to the front, in order", () => {
    const { batch, rest } = takeBatch(fill(3));
    const later = enqueueUsage(rest, usage(50), true);
    const back = putBack(later, batch, true);
    expect(back.usage.map((event) => event.id)).toEqual([id(0), id(1), id(2), id(50)]);
  });

  it("usage does not come back if the consent went away in the meantime", () => {
    let queue = fill(2);
    queue = enqueueCampaign(queue, campaignEvent("campaign_shown", CAMPAIGN, id(902), AT));
    const { batch, rest } = takeBatch(queue);
    const back = putBack(rest, batch, false);
    expect(back.usage).toEqual([]);
    expect(back.campaign).toHaveLength(1);
  });

  it("a batch is forgotten once taken in, retried when there was no answer, and never resent after a refusal", () => {
    expect(batchFate({ ok: true })).toBe("done");
    for (const code of ["network", "timeout", "unavailable", "rate_limited"]) expect(batchFate({ ok: false, code })).toBe("retry");
    for (const code of ["validation_failed", "payload_too_large", "unauthenticated", "maintenance", "internal"]) expect(batchFate({ ok: false, code })).toBe("drop");
  });

  it("everything queued fits the contract's event shape", () => {
    let queue = fill(2);
    queue = enqueueCampaign(queue, campaignEvent("campaign_shown", CAMPAIGN, id(903), AT));
    const batch: ClientEvent[] = takeBatch(queue).batch;
    for (const event of batch) {
      expect(typeof event.id).toBe("string");
      expect(event.at).toBe(AT);
    }
  });
});
