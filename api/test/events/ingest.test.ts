import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { CAMPAIGN_EVENT_TYPES, MEMBER_EVENT_TYPES, type EventsResponse } from "@/src/contract/api";

import { CAMPAIGN_EVENTS_PER_KIND, USAGE_EVENTS_PER_DAY } from "../../src/modules/events";
import { EVENTS_MAX } from "../../src/modules/events/schemas";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { grantConsent, makeCampaign, makeMember, makeStaff, memberClient, randomCedula, setFlag, staffClient } from "../helpers/factories";

/**
 * `POST /me/events` through the real app: what is stored, what is dropped without a word, what
 * is refused, and that a batch sent twice counts once.
 */

let t: TestApp;

const HOUR = 3_600_000;

type Signed = { id: string; phone: TestClient };

/** A member with the app open. `consent: true` grants `personalisation`. */
async function signedIn(options: { consent?: boolean } = {}): Promise<Signed> {
  const member = await makeMember(t);
  if (options.consent) await grantConsent(t, member.row.id, "personalisation");
  return { id: member.row.id, phone: await memberClient(t, member.row.id) };
}

const iso = (offsetMs = 0) => new Date(t.clock.now().getTime() + offsetMs).toISOString();

function usageEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: crypto.randomUUID(), type: "item_view", at: iso(), ...overrides };
}

function campaignEvent(campaignId: string, type = "campaign_shown", overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: crypto.randomUUID(), type, at: iso(), campaignId, ...overrides };
}

function send(phone: TestClient, events: unknown[]) {
  return phone.post<EventsResponse>("/me/events", { events });
}

function usageRows(memberId: string) {
  return t.db.selectFrom("member_events").selectAll().where("member_id", "=", memberId).orderBy("id").execute();
}

function campaignRows(memberId: string) {
  return t.db.selectFrom("campaign_events").selectAll().where("member_id", "=", memberId).orderBy("id").execute();
}

async function totalRows(): Promise<number> {
  const result = await sql<{ n: number }>`SELECT ((SELECT count(*) FROM member_events) + (SELECT count(*) FROM campaign_events))::int AS n`.execute(t.db);
  return result.rows[0]?.n ?? 0;
}

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

afterEach(async () => {
  await setFlag(t, "events_capture", true);
  t.clock.reset();
});

describe("usage events", () => {
  it("are stored for a member who granted personalisation, with every field the phone sent", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const eventId = crypto.randomUUID();
    const at = iso(-5 * 60_000);
    const res = await send(phone, [
      { id: eventId, type: "item_view", at, surface: "/menu", itemId: "cold-brew", section: "filter", storeId: "calle-93", props: { position: 3, fromPick: true, source: "home_card" } },
    ]);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: 1 });
    const rows = await usageRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_id: eventId,
      member_id: id,
      type: "item_view",
      surface: "/menu",
      item_id: "cold-brew",
      section: "filter",
      store_id: "calle-93",
      props: { position: 3, fromPick: true, source: "home_card" },
    });
    expect(rows[0]?.occurred_at.toISOString()).toBe(at);
  });

  it("every usage event name of the contract is taken, bare", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const res = await send(phone, MEMBER_EVENT_TYPES.map((type) => ({ id: crypto.randomUUID(), type, at: iso() })));
    expect(res.status).toBe(202);
    expect(res.body.accepted).toBe(MEMBER_EVENT_TYPES.length);
    const rows = await usageRows(id);
    expect(rows.map((row) => row.type).sort()).toEqual([...MEMBER_EVENT_TYPES].sort());
    expect(rows[0]).toMatchObject({ surface: null, item_id: null, section: null, store_id: null, props: {} });
  });

  it("are dropped without a word for a member who never granted personalisation", async () => {
    const { id, phone } = await signedIn();
    const res = await send(phone, [usageEvent(), usageEvent({ type: "app_open" })]);
    expect(res.status).toBe(202);
    // the same answer a consenting member gets: the drop is silent
    expect(res.body).toEqual({ accepted: 2 });
    expect(await usageRows(id)).toHaveLength(0);
  });

  it("stop being stored the moment the consent is withdrawn, and start again when it comes back", async () => {
    const { id, phone } = await signedIn({ consent: true });
    await send(phone, [usageEvent()]);
    expect(await usageRows(id)).toHaveLength(1);

    await grantConsent(t, id, "personalisation", false, { source: "settings" });
    expect((await send(phone, [usageEvent()])).status).toBe(202);
    expect(await usageRows(id)).toHaveLength(1);

    await grantConsent(t, id, "personalisation", true, { source: "settings" });
    await send(phone, [usageEvent()]);
    expect(await usageRows(id)).toHaveLength(2);
  });

  it("another consent is not this consent", async () => {
    const { id, phone } = await signedIn();
    await grantConsent(t, id, "marketing_email");
    await send(phone, [usageEvent()]);
    expect(await usageRows(id)).toHaveLength(0);
  });

  it("are dropped for everybody while events_capture is off", async () => {
    const { id, phone } = await signedIn({ consent: true });
    await setFlag(t, "events_capture", false);
    const res = await send(phone, [usageEvent(), usageEvent()]);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: 2 });
    expect(await usageRows(id)).toHaveLength(0);

    await setFlag(t, "events_capture", true);
    await send(phone, [usageEvent()]);
    expect(await usageRows(id)).toHaveLength(1);
  });

  it("belong to the member of the session, whoever else is signed in elsewhere", async () => {
    const one = await signedIn({ consent: true });
    const two = await signedIn({ consent: true });
    await send(one.phone, [usageEvent(), usageEvent()]);
    await send(two.phone, [usageEvent()]);
    expect(await usageRows(one.id)).toHaveLength(2);
    expect(await usageRows(two.id)).toHaveLength(1);
  });

  it("stop at the daily allowance of one member", async () => {
    const { id, phone } = await signedIn({ consent: true });
    await sql`
      INSERT INTO member_events (event_id, member_id, type, occurred_at)
      SELECT gen_random_uuid(), ${id}::uuid, 'app_open', ${new Date(t.clock.now().getTime() - HOUR)}::timestamptz FROM generate_series(1, ${USAGE_EVENTS_PER_DAY - 2}::int)`.execute(t.db);

    const res = await send(phone, [usageEvent(), usageEvent(), usageEvent(), usageEvent()]);
    expect(res.status).toBe(202);
    expect(await usageRows(id)).toHaveLength(USAGE_EVENTS_PER_DAY);
    await send(phone, [usageEvent()]);
    expect(await usageRows(id)).toHaveLength(USAGE_EVENTS_PER_DAY);

    // a day later yesterday's events no longer count
    t.clock.advance(25 * HOUR);
    await send(phone, [usageEvent()]);
    expect(await usageRows(id)).toHaveLength(USAGE_EVENTS_PER_DAY + 1);
  });
});

describe("campaign events", () => {
  it("are stored without any consent, under the names the campaigns module reads", async () => {
    const { id, phone } = await signedIn();
    const campaign = await makeCampaign(t);
    const at = iso(-60_000);
    const res = await send(phone, CAMPAIGN_EVENT_TYPES.map((type) => campaignEvent(campaign.id, type, { at })));

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: 3 });
    const rows = await campaignRows(id);
    expect(rows.map((row) => row.type)).toEqual(["shown", "tapped", "dismissed"]);
    expect(rows.every((row) => row.campaign_id === campaign.id && row.occurred_at.toISOString() === at)).toBe(true);
    expect(await usageRows(id)).toHaveLength(0);
  });

  it("are stored while events_capture is off and while the campaigns flag is off", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const campaign = await makeCampaign(t);
    await setFlag(t, "events_capture", false);
    expect(await t.ctx.flags.get("campaigns")).toBe(false);

    const res = await send(phone, [usageEvent(), campaignEvent(campaign.id), usageEvent()]);
    expect(res.status).toBe(202);
    expect(await campaignRows(id)).toHaveLength(1);
    expect(await usageRows(id)).toHaveLength(0);
  });

  it("travel in one batch with usage events, each to its table", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const campaign = await makeCampaign(t);
    const res = await send(phone, [usageEvent({ type: "app_open" }), campaignEvent(campaign.id), usageEvent(), campaignEvent(campaign.id, "campaign_tapped")]);
    expect(res.body).toEqual({ accepted: 4 });
    expect((await usageRows(id)).map((row) => row.type)).toEqual(["app_open", "item_view"]);
    expect((await campaignRows(id)).map((row) => row.type)).toEqual(["shown", "tapped"]);
  });

  it("about a campaign that does not exist, or was never published, are dropped and the rest of the batch is kept", async () => {
    const { id, phone } = await signedIn();
    const live = await makeCampaign(t);
    const paused = await makeCampaign(t, { status: "paused" });
    const ended = await makeCampaign(t, { status: "ended" });
    const draft = await makeCampaign(t, { status: "draft" });

    const res = await send(phone, [campaignEvent(crypto.randomUUID()), campaignEvent(draft.id), campaignEvent(live.id), campaignEvent(paused.id), campaignEvent(ended.id)]);
    expect(res.status).toBe(202);
    // an impression queued on the phone before the pause or the end still counts
    expect((await campaignRows(id)).map((row) => row.campaign_id).sort()).toEqual([live.id, paused.id, ended.id].sort());
  });

  it("stop at a fixed number per member, campaign and kind, so one phone cannot inflate the numbers", async () => {
    const { id, phone } = await signedIn();
    const other = await signedIn();
    const campaign = await makeCampaign(t);

    await send(phone, Array.from({ length: CAMPAIGN_EVENTS_PER_KIND - 5 }, () => campaignEvent(campaign.id)));
    const res = await send(phone, [...Array.from({ length: 12 }, () => campaignEvent(campaign.id)), campaignEvent(campaign.id, "campaign_tapped")]);
    expect(res.status).toBe(202);
    const rows = await campaignRows(id);
    expect(rows.filter((row) => row.type === "shown")).toHaveLength(CAMPAIGN_EVENTS_PER_KIND);
    expect(rows.filter((row) => row.type === "tapped")).toHaveLength(1);

    await send(phone, [campaignEvent(campaign.id)]);
    expect((await campaignRows(id)).filter((row) => row.type === "shown")).toHaveLength(CAMPAIGN_EVENTS_PER_KIND);

    // the bound is per member: the next member's impression is stored
    await send(other.phone, [campaignEvent(campaign.id)]);
    expect(await campaignRows(other.id)).toHaveLength(1);
  });

  it("a replay does not use up the room of a new event when the bound is near", async () => {
    const { id, phone } = await signedIn();
    const campaign = await makeCampaign(t);
    const first = Array.from({ length: CAMPAIGN_EVENTS_PER_KIND - 1 }, () => campaignEvent(campaign.id));
    await send(phone, first);
    const late = campaignEvent(campaign.id);
    await send(phone, [...first.slice(0, 10), late]);
    const rows = await campaignRows(id);
    expect(rows).toHaveLength(CAMPAIGN_EVENTS_PER_KIND);
    expect(rows.map((row) => row.event_id)).toContain(late.id);
  });
});

describe("the phone's clock", () => {
  it("an event from the future happened now, and one older than a day happened a day ago", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const campaign = await makeCampaign(t);
    const before = t.clock.now().getTime();
    const res = await send(phone, [
      usageEvent({ at: iso(3 * HOUR) }),
      usageEvent({ at: iso(-72 * HOUR) }),
      usageEvent({ at: iso(-2 * HOUR) }),
      usageEvent({ at: "2019-01-01T00:00:00-05:00" }),
      campaignEvent(campaign.id, "campaign_shown", { at: iso(40 * 24 * HOUR) }),
      campaignEvent(campaign.id, "campaign_tapped", { at: iso(-40 * 24 * HOUR) }),
    ]);
    const after = t.clock.now().getTime();
    expect(res.status).toBe(202);

    const usage = (await usageRows(id)).map((row) => row.occurred_at.getTime());
    const within = (time: number | undefined, offset: number) => {
      expect(time).toBeGreaterThanOrEqual(before + offset);
      expect(time).toBeLessThanOrEqual(after + offset);
    };
    within(usage[0], 0);
    within(usage[1], -24 * HOUR);
    // inside the window: kept as sent (to the millisecond the phone gave)
    expect(Math.abs((usage[2] ?? 0) - (before - 2 * HOUR))).toBeLessThan(1000);
    within(usage[3], -24 * HOUR);

    const campaigns = (await campaignRows(id)).map((row) => row.occurred_at.getTime());
    within(campaigns[0], 0);
    within(campaigns[1], -24 * HOUR);
  });

  it("an offset is understood: the instant is kept, not the wall clock", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const instant = new Date(Math.floor(t.clock.now().getTime() / 1000) * 1000 - HOUR);
    const bogota = new Date(instant.getTime() - 5 * HOUR).toISOString().replace("Z", "-05:00");
    await send(phone, [usageEvent({ at: bogota })]);
    expect((await usageRows(id))[0]?.occurred_at.toISOString()).toBe(instant.toISOString());
  });
});

describe("sent twice, counted once", () => {
  it("a replayed batch gets the same answer and adds no row", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const campaign = await makeCampaign(t);
    const batch = [usageEvent(), usageEvent({ type: "app_open" }), campaignEvent(campaign.id), campaignEvent(campaign.id, "campaign_dismissed")];

    const first = await send(phone, batch);
    const second = await send(phone, batch);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.body).toEqual(first.body);
    expect(await usageRows(id)).toHaveLength(2);
    expect(await campaignRows(id)).toHaveLength(2);
  });

  it("a replay does not move the time of the first delivery", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const event = usageEvent({ at: iso(-HOUR) });
    await send(phone, [event]);
    const [stored] = await usageRows(id);
    await send(phone, [{ ...event, at: iso(-2 * HOUR), itemId: "otro" }]);
    expect(await usageRows(id)).toEqual([stored]);
  });

  it("the same id twice in one batch is one event, however the id is spelt", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const campaign = await makeCampaign(t);
    const usage = usageEvent();
    const shown = campaignEvent(campaign.id);
    const res = await send(phone, [usage, { ...usage, id: String(usage.id).toUpperCase() }, shown, shown]);
    expect(res.status).toBe(202);
    expect(await usageRows(id)).toHaveLength(1);
    expect(await campaignRows(id)).toHaveLength(1);
  });

  it("ten deliveries of one batch at once leave each event once", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const campaign = await makeCampaign(t, { maxImpressionsPerMember: 5 });
    const batch = [...Array.from({ length: 10 }, () => usageEvent()), ...Array.from({ length: 5 }, () => campaignEvent(campaign.id))];

    const answers = await Promise.all(Array.from({ length: 10 }, () => send(phone, batch)));
    expect(answers.map((res) => res.status)).toEqual(Array(10).fill(202));
    expect(new Set(answers.map((res) => res.body.accepted))).toEqual(new Set([15]));
    expect(await usageRows(id)).toHaveLength(10);
    expect(await campaignRows(id)).toHaveLength(5);
  });

  it("many different batches at once near the bound never pass it", async () => {
    const { id, phone } = await signedIn();
    const campaign = await makeCampaign(t);
    const answers = await Promise.all(Array.from({ length: 8 }, () => send(phone, Array.from({ length: 6 }, () => campaignEvent(campaign.id)))));
    expect(answers.every((res) => res.status === 202)).toBe(true);
    expect(await campaignRows(id)).toHaveLength(CAMPAIGN_EVENTS_PER_KIND);
  });

  it("an id another member already used is not stored again and not taken over", async () => {
    const one = await signedIn({ consent: true });
    const two = await signedIn({ consent: true });
    const campaign = await makeCampaign(t);
    const usage = usageEvent();
    const shown = campaignEvent(campaign.id);
    await send(one.phone, [usage, shown]);

    const res = await send(two.phone, [usage, shown]);
    expect(res.status).toBe(202);
    // the answer does not say whether the ids were known
    expect(res.body).toEqual({ accepted: 2 });
    expect(await usageRows(two.id)).toHaveLength(0);
    expect(await campaignRows(two.id)).toHaveLength(0);
    expect(await usageRows(one.id)).toHaveLength(1);
    expect(await campaignRows(one.id)).toHaveLength(1);
  });
});

describe("what is refused", () => {
  const refusals: [string, () => unknown, string][] = [
    ["an event name nobody knows", () => ({ events: [usageEvent({ type: "purchase" })] }), "events.0.type"],
    ["a campaign event under its stored name", () => ({ events: [{ id: crypto.randomUUID(), type: "shown", at: iso(), campaignId: crypto.randomUUID() }] }), "events.0.type"],
    ["an event with no name", () => ({ events: [{ id: crypto.randomUUID(), at: iso() }] }), "events.0.type"],
    ["an id that is not a UUID", () => ({ events: [usageEvent({ id: "1" })] }), "events.0.id"],
    ["no id", () => ({ events: [{ type: "app_open", at: iso() }] }), "events.0.id"],
    ["a time that is not a time", () => ({ events: [usageEvent({ at: "ayer" })] }), "events.0.at"],
    ["no time", () => ({ events: [{ id: crypto.randomUUID(), type: "app_open" }] }), "events.0.at"],
    ["a campaign event without its campaign", () => ({ events: [{ id: crypto.randomUUID(), type: "campaign_shown", at: iso() }] }), "events.0.campaignId"],
    ["a campaign id that is not a UUID", () => ({ events: [campaignEvent("la-de-noviembre")] }), "events.0.campaignId"],
    ["a usage event carrying a campaign", () => ({ events: [usageEvent({ campaignId: crypto.randomUUID() })] }), "events.0.campaignId"],
    ["a campaign event carrying extras", () => ({ events: [campaignEvent(crypto.randomUUID(), "campaign_shown", { props: { a: 1 } })] }), "events.0.props"],
    ["a field nobody knows", () => ({ events: [usageEvent({ userAgent: "x" })] }), "events.0.userAgent"],
    ["a sentence where an identifier goes", () => ({ events: [usageEvent({ surface: "mi pantalla favorita" })] }), "events.0.surface"],
    ["an email where an identifier goes", () => ({ events: [usageEvent({ itemId: "laura@example.com" })] }), "events.0.itemId"],
    ["a section that is too long", () => ({ events: [usageEvent({ section: "s".repeat(41) })] }), "events.0.section"],
    ["an item id that is too long", () => ({ events: [usageEvent({ itemId: "i".repeat(81) })] }), "events.0.itemId"],
    ["a store id that is not one", () => ({ events: [usageEvent({ storeId: "Calle 93" })] }), "events.0.storeId"],
    ["typed text in the extras", () => ({ events: [usageEvent({ props: { filter: "café con leche" } })] }), "events.0.props"],
    ["the search words in the extras", () => ({ events: [usageEvent({ type: "search", props: { query: "capuchino" } })] }), "events.0.props"],
    ["an extra named after a contact", () => ({ events: [usageEvent({ props: { userEmail: "x" } })] }), "events.0.props"],
    ["nested extras", () => ({ events: [usageEvent({ props: { where: { screen: "home" } } })] }), "events.0.props"],
    ["a list in the extras", () => ({ events: [usageEvent({ props: { ids: ["a", "b"] } })] }), "events.0.props"],
    ["extras that are a list", () => ({ events: [usageEvent({ props: ["a"] })] }), "events.0.props"],
    ["too many extras", () => ({ events: [usageEvent({ props: Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`k${index}`, index])) })] }), "events.0.props"],
    ["an extra that is too long", () => ({ events: [usageEvent({ props: { source: "s".repeat(65) } })] }), "events.0.props"],
    ["a number too large to be a small extra", () => ({ events: [usageEvent({ props: { position: 1_000_000 } })] }), "events.0.props"],
    ["a second event that is wrong", () => ({ events: [usageEvent(), usageEvent({ type: "nope" })] }), "events.1.type"],
    ["events that are not a list", () => ({ events: "todos" }), "events"],
    ["no events at all", () => ({}), "events"],
    ["something beside the events", () => ({ events: [], memberId: crypto.randomUUID() }), "memberId"],
    ["more events than a batch holds", () => ({ events: Array.from({ length: EVENTS_MAX + 1 }, () => usageEvent()) }), "events"],
  ];

  it.each(refusals)("refuses %s, whole, and stores nothing", async (_label, build, field) => {
    const { phone } = await signedIn({ consent: true });
    const before = await totalRows();
    const res = await phone.post("/me/events", build());
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("validation_failed");
    expect(Object.keys(res.error?.fields ?? {})).toContain(field);
    expect(await totalRows()).toBe(before);
  });

  it("refuses a cedula wherever it hides, and never says it back", async () => {
    const { phone } = await signedIn({ consent: true });
    const cedula = randomCedula();
    const dotted = `${cedula.slice(0, 1)}.${cedula.slice(1, 4)}.${cedula.slice(4, 7)}.${cedula.slice(7)}`;
    const before = await totalRows();

    const attempts: Record<string, unknown>[] = [
      { surface: `/buscar/${cedula}` },
      { itemId: cedula },
      { section: dotted },
      { props: { ref: cedula } },
      { props: { ref: Number(cedula) } },
      { props: { ref: dotted } },
      { props: { ref: `cc-${cedula}` } },
      { props: { [`k${cedula}`]: true, cedula: "x" } },
      { props: { celular: "x3001234567" } },
    ];
    for (const fields of attempts) {
      const res = await send(phone, [usageEvent(fields)]);
      expect(res.status, JSON.stringify(Object.keys(fields))).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
      expect(res.text).not.toContain(cedula);
      expect(res.text).not.toContain(dotted);
    }
    expect(await totalRows()).toBe(before);
    expect(t.logText()).not.toContain(cedula);
    expect(t.logText()).not.toContain(dotted);
  });

  it("an id of ours is not mistaken for a personal number", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const reward = "00000000-1234-4567-8901-123456789012";
    const res = await send(phone, [usageEvent({ type: "reward_view", itemId: reward, surface: `/rewards/${reward}`, props: { rewardId: reward, cost: 300 } })]);
    expect(res.status).toBe(202);
    expect((await usageRows(id))[0]).toMatchObject({ item_id: reward, props: { rewardId: reward, cost: 300 } });
  });

  it("takes a full batch and an empty one", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const full = await send(phone, Array.from({ length: EVENTS_MAX }, () => usageEvent({ props: { position: 1 } })));
    expect(full.status).toBe(202);
    expect(full.body).toEqual({ accepted: EVENTS_MAX });
    expect(await usageRows(id)).toHaveLength(EVENTS_MAX);

    const empty = await send(phone, []);
    expect(empty.status).toBe(202);
    expect(empty.body).toEqual({ accepted: 0 });
  });

  it("a body larger than the app accepts is 413, not a crash", async () => {
    const { phone } = await signedIn({ consent: true });
    const before = await totalRows();
    const res = await phone.post("/me/events", { events: [], padding: "x".repeat(70 * 1024) });
    expect(res.status).toBe(413);
    expect(res.error?.code).toBe("payload_too_large");
    expect(await totalRows()).toBe(before);
  });

  it("what the phone sent is not written to the logs", async () => {
    const { phone } = await signedIn({ consent: true });
    const res = await send(phone, [usageEvent({ itemId: "zz-marca-unica-en-el-log", props: { source: "zz-otra-marca" } })]);
    expect(res.status).toBe(202);
    expect(t.logText()).not.toContain("zz-marca-unica-en-el-log");
    expect(t.logText()).not.toContain("zz-otra-marca");
  });
});

describe("who may send events", () => {
  it("nobody without a member session, and nothing is stored", async () => {
    const campaign = await makeCampaign(t);
    const before = await totalRows();
    const batch = { events: [usageEvent(), campaignEvent(campaign.id)] };

    const visitor = await t.client().post("/me/events", batch);
    expect(visitor.status).toBe(401);
    expect(visitor.error?.code).toBe("unauthenticated");

    for (const role of ["cashier", "store_lead", "admin"] as const) {
      const person = await makeStaff(t, { role });
      const res = await (await staffClient(t, person.row.id)).post("/me/events", batch);
      expect(res.status, role).toBe(401);
    }
    expect(await totalRows()).toBe(before);
  });

  it("a suspended member is told so and nothing is stored", async () => {
    const member = await makeMember(t, { status: "suspended" });
    const phone = await memberClient(t, member.row.id);
    const campaign = await makeCampaign(t);
    const res = await send(phone, [campaignEvent(campaign.id)]);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
    expect(await campaignRows(member.row.id)).toHaveLength(0);
  });

  it("a foreign page cannot post events for a signed-in member", async () => {
    const { id, phone } = await signedIn({ consent: true });
    const res = await phone.post("/me/events", { events: [usageEvent()] }, { bare: true });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("csrf_failed");
    expect(await usageRows(id)).toHaveLength(0);
  });

  it("is refused during maintenance, like every write", async () => {
    const { id, phone } = await signedIn({ consent: true });
    await setFlag(t, "maintenance", true);
    try {
      const res = await send(phone, [usageEvent()]);
      expect(res.status).toBe(503);
      expect(res.error?.code).toBe("maintenance");
    } finally {
      await setFlag(t, "maintenance", false);
    }
    expect(await usageRows(id)).toHaveLength(0);
  });
});
