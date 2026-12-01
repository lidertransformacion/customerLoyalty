import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { FeedbackAlertsResponse, FeedbackDueResponse, FeedbackResponse, MemberOrderView } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { fakeClaude, jsonMessage, message, rateLimited, refusal, type FakeClaude } from "../helpers/claude";
import { grantConsent, makeMember, makePilotStore, makePurchase, makeStaff, memberClient, setFlag, staffClient } from "../helpers/factories";
import { act, bar, guest, orderBody, placed, type Guest } from "../orders/helpers";

let t: TestApp;
let claude: FakeClaude;

const negative = { sentiment: "negative", score: -0.8, topics: ["preparacion", "servicio"], urgency: "repair", summary: "El cliente recibió leche entera en vez de avena." };
const positive = { sentiment: "positive", score: 0.9, topics: ["sabor"], urgency: "none", summary: "Le encantó el flat white." };

beforeAll(async () => {
  claude = fakeClaude(jsonMessage(positive));
  t = await createTestApp({ claude });
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  await setFlag(t, "table_order", true);
  await setFlag(t, "feedback", true);
  await setFlag(t, "ai_sentiment", true);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  claude.calls.length = 0;
  claude.queue.length = 0;
  claude.fallback = jsonMessage(positive);
  await setFlag(t, "ai_sentiment", true);
});

/** A member with an order the bar handed over. */
async function delivered(): Promise<{ who: Guest; order: MemberOrderView }> {
  const who = await guest(t);
  const order = await placed(who, orderBody());
  const cashier = await bar(t);
  const res = await act(cashier, order.id, "deliver");
  expect(res.status).toBe(200);
  return { who, order };
}

function rate(who: Guest, body: object) {
  return who.client.post<FeedbackResponse>("/me/feedback", body);
}

async function analyses(feedbackId: string) {
  return t.db.selectFrom("feedback_analyses").selectAll().where("feedback_id", "=", feedbackId).orderBy("id").execute();
}

async function alertOf(feedbackId: string) {
  return t.db.selectFrom("feedback_alerts").selectAll().where("feedback_id", "=", feedbackId).executeTakeFirst();
}

describe("GET /me/feedback/due and POST /me/feedback", () => {
  it("offers the delivered order, takes 1–5 stars and a comment once, then offers nothing in that visit", async () => {
    const { who, order } = await delivered();
    const due = await who.client.get<FeedbackDueResponse>("/me/feedback/due");
    expect(due.status).toBe(200);
    expect(due.body.due).toMatchObject({ subject: "order", subjectId: order.id, storeId: "calle-93" });

    const res = await rate(who, { subject: "order", subjectId: order.id, rating: 5, comment: "  Delicioso   todo  " });
    expect(res.status).toBe(201);
    expect(res.body.feedback).toMatchObject({ subject: "order", subjectId: order.id, rating: 5, storeId: "calle-93" });
    const row = await t.db.selectFrom("feedback").selectAll().where("id", "=", res.body.feedback.id).executeTakeFirstOrThrow();
    expect(row.comment).toBe("Delicioso todo");

    const again = await rate(who, { subject: "order", subjectId: order.id, rating: 4 });
    expect(again.status).toBe(409);
    expect(again.error?.details).toMatchObject({ feedback: "already_answered" });
    expect((await who.client.get<FeedbackDueResponse>("/me/feedback/due")).body.due).toBeNull();
  });

  it("offers a registered purchase too; «Ahora no» is a skip that is never asked again", async () => {
    const who = await guest(t);
    const purchase = await makePurchase(t, who.id);
    const due = await who.client.get<FeedbackDueResponse>("/me/feedback/due");
    expect(due.body.due).toMatchObject({ subject: "purchase", subjectId: purchase.purchase.id });
    const skip = await rate(who, { subject: "purchase", subjectId: purchase.purchase.id, rating: null });
    expect(skip.status).toBe(201);
    expect(skip.body.feedback.rating).toBeNull();
    t.clock.advance(4 * 3_600_000);
    expect((await who.client.get<FeedbackDueResponse>("/me/feedback/due")).body.due).toBeNull();
  });

  it("refuses a comment without stars, one over 280, another member's order, an open order and an old one", async () => {
    const { who, order } = await delivered();
    expect((await rate(who, { subject: "order", subjectId: order.id, rating: null, comment: "hola" })).status).toBe(400);
    expect((await rate(who, { subject: "order", subjectId: order.id, rating: 3, comment: "x".repeat(281) })).error?.fields).toMatchObject({ comment: "too_long" });
    expect((await rate(who, { subject: "order", subjectId: order.id, rating: 6 })).status).toBe(400);

    const stranger = await guest(t);
    expect((await rate(stranger, { subject: "order", subjectId: order.id, rating: 3 })).status).toBe(404);

    const open = await placed(who, orderBody({ storeId: "zona-g" }));
    const notYet = await rate(who, { subject: "order", subjectId: open.id, rating: 3 });
    expect(notYet.status).toBe(409);
    expect(notYet.error?.details).toMatchObject({ feedback: "not_delivered" });

    t.clock.advance(25 * 3_600_000);
    const late = await rate(who, { subject: "order", subjectId: order.id, rating: 3 });
    expect(late.status).toBe(409);
    expect(late.error?.details).toMatchObject({ feedback: "window_closed" });
  });

  it("is off with the `feedback` flag", async () => {
    await setFlag(t, "feedback", false);
    const who = await guest(t);
    expect((await who.client.get("/me/feedback/due")).error?.code).toBe("feature_off");
    await setFlag(t, "feedback", true);
  });
});

describe("alerts and the sentiment queue", () => {
  it("a 1–2 star rating without a comment raises an alert at once, and the model is never called", async () => {
    // what earlier tests left in the queue goes first
    await t.ctx.ai.drainFeedback(50);
    claude.calls.length = 0;
    const { who, order } = await delivered();
    const res = await rate(who, { subject: "order", subjectId: order.id, rating: 1 });
    expect(res.status).toBe(201);
    expect((await alertOf(res.body.feedback.id))?.reason).toBe("low_rating");
    await t.ctx.ai.drainFeedback();
    expect(claude.calls).toHaveLength(0);
    expect(await analyses(res.body.feedback.id)).toHaveLength(0);
  });

  it("a negative comment is scrubbed, analysed once (low effort, structured) and raises a repair alert", async () => {
    claude.queue.push(jsonMessage(negative));
    const { who, order } = await delivered();
    const res = await rate(who, { subject: "order", subjectId: order.id, rating: 3, comment: "Pedí avena y me dieron entera. Llámenme al 310 555 1234 o a laura@correo.com, soy @laurag" });
    expect(res.status).toBe(201);
    // nothing happened inside the member's request
    expect(claude.calls).toHaveLength(0);
    expect(await alertOf(res.body.feedback.id)).toBeUndefined();

    expect(await t.ctx.ai.drainFeedback()).toBeGreaterThanOrEqual(1);
    const sent = JSON.stringify(claude.calls.at(-1));
    expect(sent).toContain("Pedí avena y me dieron entera.");
    expect(sent).not.toMatch(/310 555 1234|laura@correo\.com|@laurag|Laura|Gómez/);
    expect(sent).toContain("[número]");
    expect(claude.calls.at(-1)?.output_config?.effort).toBe("low");

    const [analysis] = await analyses(res.body.feedback.id);
    expect(analysis).toMatchObject({ status: "done", sentiment: "negative", urgency: "repair", topics: ["preparacion", "servicio"], summary: negative.summary });
    expect((await alertOf(res.body.feedback.id))?.reason).toBe("repair");

    const usage = await t.db.selectFrom("ai_usage").selectAll().where("purpose", "=", "sentiment").orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(usage).toMatchObject({ model: "claude-opus-5-5", outcome: "ok", input_tokens: 120, output_tokens: 300, cache_read_tokens: 2000 });
    expect(Number(usage.cost_usd)).toBeCloseTo((120 * 4 + 300 * 20 + 2000 * 0.2) / 1_000_000, 6);
    // logs carry tokens and cost, never the comment
    expect(t.logText()).not.toContain("avena");
    expect(t.logText()).toContain("\"ai\":\"sentiment\"");
  });

  it("a positive comment raises nothing; a 2-star comment keeps its alert even when the model is happy", async () => {
    const a = await delivered();
    const good = await rate(a.who, { subject: "order", subjectId: a.order.id, rating: 5, comment: "Delicioso" });
    const b = await delivered();
    const low = await rate(b.who, { subject: "order", subjectId: b.order.id, rating: 2, comment: "Bien" });
    await t.ctx.ai.drainFeedback();
    expect(await alertOf(good.body.feedback.id)).toBeUndefined();
    expect((await alertOf(low.body.feedback.id))?.reason).toBe("low_rating");
  });

  it("retries a 429 with backoff inside the call", async () => {
    claude.queue.push(rateLimited(), jsonMessage(positive));
    const { who, order } = await delivered();
    const res = await rate(who, { subject: "order", subjectId: order.id, rating: 4, comment: "Rico" });
    const before = claude.calls.length;
    await t.ctx.ai.drainFeedback();
    expect(claude.calls.length - before).toBe(2);
    expect((await analyses(res.body.feedback.id))[0]?.status).toBe("done");
  });

  it("a refusal is recorded and not retried; max_tokens and an answer out of shape are `invalid`", async () => {
    claude.queue.push(refusal());
    const one = await delivered();
    const refused = await rate(one.who, { subject: "order", subjectId: one.order.id, rating: 4, comment: "Uno" });
    await t.ctx.ai.drainFeedback();
    expect((await analyses(refused.body.feedback.id)).map((row) => row.status)).toEqual(["refused"]);

    claude.queue.push(message("{\"sentiment\":", { stop_reason: "max_tokens" }));
    const two = await delivered();
    const cut = await rate(two.who, { subject: "order", subjectId: two.order.id, rating: 4, comment: "Dos" });
    await t.ctx.ai.drainFeedback();
    expect(await analyses(cut.body.feedback.id)).toMatchObject([{ status: "invalid", note: "max_tokens" }]);

    claude.queue.push(jsonMessage({ sentiment: "furious" }));
    const three = await delivered();
    const odd = await rate(three.who, { subject: "order", subjectId: three.order.id, rating: 4, comment: "Tres" });
    await t.ctx.ai.drainFeedback();
    expect(await analyses(odd.body.feedback.id)).toMatchObject([{ status: "invalid", note: "invalid_output" }]);
    await t.ctx.ai.drainFeedback();
    expect(await analyses(odd.body.feedback.id)).toHaveLength(1);
  });

  it("with `ai_sentiment` off nothing is sent: the comment is marked skipped", async () => {
    await setFlag(t, "ai_sentiment", false);
    const { who, order } = await delivered();
    const res = await rate(who, { subject: "order", subjectId: order.id, rating: 1, comment: "Frío" });
    await t.ctx.ai.drainFeedback();
    expect(claude.calls).toHaveLength(0);
    expect(await analyses(res.body.feedback.id)).toMatchObject([{ status: "skipped", note: "flag_off" }]);
    expect((await alertOf(res.body.feedback.id))?.reason).toBe("low_rating");
  });
});

describe("the store's leads: alerts and «Marcar atendido»", () => {
  it("a lead sees their store's open alerts, marks one attended once (audited), and cannot reach another store's", async () => {
    const { who, order } = await delivered();
    const res = await rate(who, { subject: "order", subjectId: order.id, rating: 1, comment: "Muy demorado" });
    const lead = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93"] });
    const leadClient = await staffClient(t, lead.row.id, "calle-93");

    const list = await leadClient.get<FeedbackAlertsResponse>("/feedback/alerts");
    expect(list.status).toBe(200);
    const mine = list.body.items.find((item) => item.feedbackId === res.body.feedback.id)!;
    expect(mine).toMatchObject({ memberFirstName: "Laura", rating: 1, comment: "Muy demorado", reason: "low_rating", attendedAt: null, storeId: "calle-93" });
    expect(JSON.stringify(mine)).not.toMatch(/Gómez|cedula/);
    expect(list.body.open).toBeGreaterThanOrEqual(1);

    const done = await leadClient.post<{ alert: { attendedAt: string | null; attendedBy: { id: string } | null } }>(`/feedback/alerts/${mine.id}/attend`);
    expect(done.status).toBe(200);
    expect(done.body.alert.attendedBy?.id).toBe(lead.row.id);
    const twice = await leadClient.post<{ alert: { attendedAt: string | null } }>(`/feedback/alerts/${mine.id}/attend`);
    expect(twice.body.alert.attendedAt).toBe(done.body.alert.attendedAt);
    const audits = await t.db.selectFrom("audit_log").select("action").where("target_id", "=", mine.id).execute();
    expect(audits.map((row) => row.action)).toEqual(["feedback.alert_attended"]);

    const otherLead = await makeStaff(t, { role: "store_lead", storeIds: ["zona-g"] });
    const otherClient = await staffClient(t, otherLead.row.id, "zona-g");
    expect((await otherClient.post(`/feedback/alerts/${mine.id}/attend`)).status).toBe(404);
    const theirs = await otherClient.get<FeedbackAlertsResponse>("/feedback/alerts", { query: { status: "all" } });
    expect(theirs.body.items.map((item) => item.id)).not.toContain(mine.id);
  });

  it("the admin sees every store's alerts (audited) and marks them attended", async () => {
    const who = await guest(t);
    const purchase = await makePurchase(t, who.id, { storeId: "zona-g" });
    const res = await rate(who, { subject: "purchase", subjectId: purchase.purchase.id, rating: 2 });
    const admin = await makeStaff(t, { role: "admin" });
    const adminClient = await staffClient(t, admin.row.id, null);
    const list = await adminClient.get<FeedbackAlertsResponse>("/admin/feedback/alerts");
    const alert = list.body.items.find((item) => item.feedbackId === res.body.feedback.id)!;
    expect(alert).toMatchObject({ storeId: "zona-g", subject: "purchase", reason: "low_rating" });
    expect((await adminClient.post(`/admin/feedback/alerts/${alert.id}/attend`)).status).toBe(200);
    const viewed = await t.db.selectFrom("audit_log").select("action").where("action", "=", "admin.insights_viewed").execute();
    expect(viewed.length).toBeGreaterThan(0);
  });
});

describe("a deleted or withdrawn member", () => {
  it("their consent does not gate feedback (the screen says who reads it), and their feedback stays append-only", async () => {
    const member = await makeMember(t);
    await grantConsent(t, member.row.id, "personalisation", false);
    const client = await memberClient(t, member.row.id);
    const purchase = await makePurchase(t, member.row.id);
    const res = await client.post<FeedbackResponse>("/me/feedback", { subject: "purchase", subjectId: purchase.purchase.id, rating: 4 });
    expect(res.status).toBe(201);
    await expect(t.db.updateTable("feedback").set({} as never).where("id", "=", res.body.feedback.id).execute()).rejects.toThrow();
  });
});
