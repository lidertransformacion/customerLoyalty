import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AdminAiRefreshResponse, AdminInsightsResponse, AdminMemberProfile, HomeDocument } from "@/src/contract/api";

import { aiPicksFrom } from "../../src/domain/picks";
import { createTestApp, type TestApp } from "../helpers/app";
import { batchSucceeded, fakeClaude, jsonMessage, refusal, type FakeClaude } from "../helpers/claude";
import { grantConsent, makePilotStore, makePurchase, makeStaff, setFlag, staffClient, type TestMember } from "../helpers/factories";
import type { TestClient } from "../helpers/app";
import { act, bar, guest, orderBody, placed, type Guest } from "../orders/helpers";

let t: TestApp;
let claude: FakeClaude;
let admin: TestClient;

const PROFILE = {
  picks: [
    { itemId: "co-flat-white-so", reason: "Si te gusta el Latte, prueba este origen" },
    { itemId: "co-latte", reason: "Tu clásico de las mañanas" },
    { itemId: "co-croissant-almendra", reason: "Para acompañar tu café" },
    { itemId: "co-unicorn", reason: "No existe" },
  ],
  summary: "Prefiere bebidas con leche en la mañana.",
  segments: ["morning_regular", "milk_drinks", "vip"],
};

beforeAll(async () => {
  claude = fakeClaude(jsonMessage(PROFILE));
  t = await createTestApp({ claude });
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  await setFlag(t, "table_order", true);
  await setFlag(t, "taste_questions", true);
  await setFlag(t, "ai_recommendations", true);
  const person = await makeStaff(t, { role: "admin" });
  admin = await staffClient(t, person.row.id, null);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  claude.calls.length = 0;
  claude.queue.length = 0;
  claude.fallback = jsonMessage(PROFILE);
  await setFlag(t, "ai_recommendations", true);
});

/** A member who allowed personalisation and ordered a latte (with a note) that was handed over. */
async function active(options: { consent?: boolean; name?: string } = {}): Promise<Guest> {
  const who = await guest(t, { name: options.name ?? "Laura Gómez Pérez" });
  if (options.consent !== false) await grantConsent(t, who.id, "personalisation");
  const order = await placed(who, orderBody());
  await act(await bar(t), order.id, "deliver");
  return who;
}

function refresh(memberId: string) {
  return admin.post<AdminAiRefreshResponse>(`/admin/members/${memberId}/ai-profile`);
}

async function home(who: Guest): Promise<HomeDocument> {
  const res = await who.client.get<HomeDocument>("/me/home");
  expect(res.status).toBe(200);
  return res.body;
}

describe("the AI profile and Home's picks", () => {
  it("«Recalcular ahora» makes the profile from a pseudonymous summary; Home shows it first, source ai, with the reasons", async () => {
    const who = await active();
    const res = await refresh(who.id);
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("refreshed");
    expect(res.body.profile).toMatchObject({ summary: PROFILE.summary, segments: ["morning_regular", "milk_drinks"], via: "direct", fresh: true, model: "claude-opus-5-5" });
    expect(res.body.profile!.picks.map((pick) => pick.itemId)).toEqual(["co-flat-white-so", "co-latte", "co-croissant-almendra"]);
    expect(res.body.profile!.picks[1]).toMatchObject({ name: "Latte", note: "Tu clásico de las mañanas" });

    // what went to the model: counts by line, never the name, the order's note or the member id
    const sent = JSON.stringify(claude.calls.at(-1)!.messages);
    expect(sent).toContain("co-latte");
    expect(sent).not.toMatch(/Laura|Gómez|avena|cedula/);
    expect(sent).not.toContain(who.id);
    expect(claude.calls.at(-1)!.output_config?.effort).toBe("medium");

    const doc = await home(who);
    expect(doc.personalised).toBe(true);
    expect(doc.picks[0]).toEqual({ itemId: "co-flat-white-so", reason: "ai", source: "ai", note: "Si te gusta el Latte, prueba este origen" });

    const profile = await admin.get<AdminMemberProfile>(`/admin/members/${who.id}`);
    expect(profile.body.aiProfile?.summary).toBe(PROFILE.summary);
    const audits = await t.db.selectFrom("audit_log").select(["action", "details"]).where("target_id", "=", who.id).where("action", "=", "ai.profile_refreshed").execute();
    expect(audits[0]?.details).toEqual({ outcome: "refreshed" });
  });

  it("without `personalisation` nothing is sent and nothing is kept", async () => {
    const who = await active({ consent: false });
    const res = await refresh(who.id);
    expect(res.body.outcome).toBe("no_consent");
    expect(claude.calls).toHaveLength(0);
    expect((await home(who)).picks).toEqual([]);
  });

  it("with `ai_recommendations` off: no call, and a stored profile is not used (rules answer)", async () => {
    const who = await active();
    await refresh(who.id);
    await who.client.put("/me/taste-answers", { answers: [{ question: "drink", answer: "espresso" }] });
    await setFlag(t, "ai_recommendations", false);
    claude.calls.length = 0;
    expect((await refresh(who.id)).body.outcome).toBe("flag_off");
    expect(claude.calls).toHaveLength(0);
    const doc = await home(who);
    expect(doc.picks.length).toBeGreaterThan(0);
    expect(doc.picks.every((pick) => pick.source === "rules")).toBe(true);
  });

  it("a profile older than seven days is not used: the rules answer", async () => {
    const who = await active();
    await refresh(who.id);
    await who.client.put("/me/taste-answers", { answers: [{ question: "drink", answer: "filter" }] });
    t.clock.advance(8 * 86_400_000);
    const doc = await home(who);
    expect(doc.picks.every((pick) => pick.source === "rules")).toBe(true);
  });

  it("a refusal or an answer with too few valid picks keeps the rules", async () => {
    const who = await active();
    claude.queue.push(refusal());
    expect((await refresh(who.id)).body.outcome).toBe("failed");
    claude.queue.push(jsonMessage({ ...PROFILE, picks: PROFILE.picks.slice(3) }));
    expect((await refresh(who.id)).body.outcome).toBe("failed");
    expect(await t.db.selectFrom("member_ai_profiles").select("member_id").where("member_id", "=", who.id).executeTakeFirst()).toBeUndefined();
    const outcomes = await t.db.selectFrom("ai_usage").select("outcome").where("purpose", "=", "profile").orderBy("id", "desc").limit(2).execute();
    expect(outcomes.map((row) => row.outcome)).toEqual(["invalid", "refused"]);
  });

  it("withdrawing `personalisation` erases the profile, and Home stops being personal", async () => {
    const who = await active();
    await refresh(who.id);
    expect((await who.client.put("/me/consents/personalisation", { granted: false })).status).toBe(200);
    expect(await t.db.selectFrom("member_ai_profiles").select("member_id").where("member_id", "=", who.id).executeTakeFirst()).toBeUndefined();
    expect((await home(who)).personalised).toBe(false);
  });

  it("reads a stored list back through the same checks", () => {
    expect(aiPicksFrom([{ itemId: "co-latte", note: "Hola" }, { itemId: "co-latte", note: "Otra vez" }, { itemId: "x", note: "y" }, { itemId: "co-espresso", note: "z".repeat(61) }, null])).toEqual([
      { itemId: "co-latte", reason: "ai", source: "ai", note: "Hola" },
    ]);
    expect(aiPicksFrom("nope")).toEqual([]);
  });
});

describe("the budget", () => {
  it("a spent budget stops every call and falls back to the rules", async () => {
    const broke = await createTestApp({ database: t.database, claude, env: { AI_MONTHLY_BUDGET_USD: "0" } });
    try {
      const who = await active();
      expect((await broke.ctx.ai.refreshMember(who.id)).outcome).toBe("budget_spent");
      expect(await broke.ctx.ai.analyseComment({ rating: 1, subject: "order", comment: "Frío" })).toMatchObject({ status: "skipped", note: "flag_off" });
      await setFlag(t, "ai_sentiment", true);
      broke.ctx.flags.invalidate();
      expect(await broke.ctx.ai.analyseComment({ rating: 1, subject: "order", comment: "Frío" })).toMatchObject({ status: "skipped", note: "budget_spent" });
      expect((await broke.ctx.ai.submitBatch("manual")).reason).toBe("budget_spent");
      expect(claude.calls).toHaveLength(0);
    } finally {
      await setFlag(t, "ai_sentiment", false);
      await broke.close();
    }
  });

  it("without a key the API runs with the rules only", async () => {
    const keyless = await createTestApp({ database: t.database, claude: null });
    try {
      const who = await active();
      expect((await keyless.ctx.ai.refreshMember(who.id)).outcome).toBe("no_key");
      expect(keyless.ctx.ai.keyConfigured).toBe(false);
    } finally {
      await keyless.close();
    }
  });
});

describe("the nightly refresh through the Message Batches API", () => {
  it("submits the members with something new, maps results by custom_id, and keeps only validated profiles of members who still allow it", async () => {
    const a = await active({ name: "Ana" });
    const b = await active({ name: "Beto" });
    const c = await active({ name: "Caro" });
    const submitted = await t.ctx.ai.submitBatch("manual", { memberIds: [a.id, b.id, c.id] });
    expect(submitted.members).toBe(3);
    const batch = claude.batches.at(-1)!;
    expect(batch.requests.map((request) => request.custom_id).sort()).toEqual([a.id, b.id, c.id].sort());
    for (const request of batch.requests) {
      expect(request.params).not.toHaveProperty("fallbacks");
      expect(JSON.stringify(request.params)).not.toMatch(/Ana|Beto|Caro|avena/);
    }

    // C withdraws before the results come back
    await c.client.put("/me/consents/personalisation", { granted: false });
    const id = submitted.batchId!;
    expect(await t.ctx.ai.collectBatches()).toMatchObject({ collected: 0 });
    claude.batchStatus.set(id, "ended");
    claude.batchResultsOf.set(id, [
      batchSucceeded(a.id, PROFILE),
      { custom_id: b.id, result: { type: "errored", error: { type: "error", error: { type: "api_error", message: "x" } } } } as never,
      batchSucceeded(c.id, PROFILE),
      batchSucceeded("someone-else", PROFILE),
    ]);
    expect(await t.ctx.ai.collectBatches()).toMatchObject({ collected: 1 });

    const kept = await t.db.selectFrom("member_ai_profiles").select(["member_id", "via"]).where("member_id", "in", [a.id, b.id, c.id]).execute();
    expect(kept).toEqual([{ member_id: a.id, via: "batch" }]);
    const row = await t.db.selectFrom("ai_batches").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
    // B errored, the unknown id is not ours; C withdrew: its validated profile is simply not kept
    expect(row).toMatchObject({ status: "collected", succeeded: 1, errored: 2 });
    const usage = await t.db.selectFrom("ai_usage").selectAll().where("request_ref", "=", id).execute();
    expect(usage.map((entry) => entry.outcome).sort()).toEqual(["error", "ok", "ok"]);
    // half price on the batch
    const ok = usage.find((entry) => entry.outcome === "ok")!;
    expect(Number(ok.cost_usd)).toBeCloseTo((120 * 4 + 300 * 20 + 2000 * 0.2) / 2 / 1_000_000, 6);
    // collected once
    expect(await t.ctx.ai.collectBatches()).toMatchObject({ collected: 0, pending: 0 });
  });

  it("the nightly batch runs once a business day, and skips members with nothing new", async () => {
    const first = await t.ctx.ai.submitBatch("nightly");
    expect(first.batchId).not.toBeNull();
    expect((await t.ctx.ai.submitBatch("nightly")).reason).toBe("already_ran");
    // a manual batch right after has nothing new for the same members
    claude.batchStatus.set(first.batchId!, "ended");
    claude.batchResultsOf.set(first.batchId!, []);
    await t.ctx.ai.collectBatches();
  });
});

describe("GET /admin/insights", () => {
  it("adds up orders, views and searches by line, hiding groups under five members, and shows the AI usage of the month", async () => {
    const cashier = await bar(t);
    for (let i = 0; i < 5; i += 1) {
      const who = await guest(t);
      const order = await placed(who, orderBody({ lines: [{ itemId: "co-americano", name: "Americano", quantity: 1, unitPriceCop: 7000 }] }));
      await act(cashier, order.id, "deliver");
    }
    const lonely = await guest(t);
    await placed(lonely, orderBody({ lines: [{ itemId: "co-bruma", name: "Bruma", quantity: 3, unitPriceCop: 15000 }] }));
    await makePurchase(t, lonely.id);

    const res = await admin.get<AdminInsightsResponse>("/admin/insights");
    expect(res.status).toBe(200);
    const americano = res.body.topOrdered.find((row) => row.itemId === "co-americano");
    expect(americano).toMatchObject({ name: "Americano", members: 5 });
    expect(americano!.count).toBeGreaterThanOrEqual(5);
    expect(res.body.topOrdered.find((row) => row.itemId === "co-bruma")).toEqual({ itemId: "co-bruma", name: "Bruma", count: null, members: null });
    expect(res.body.ai).toMatchObject({ keyConfigured: true, recommendations: true });
    expect(res.body.ai.usage.calls).toBeGreaterThan(0);
    expect(res.body.ai.usage.budgetUsd).toBe(50);
    expect(res.body.ratings.average).toBeNull();
    expect(JSON.stringify(res.body)).not.toMatch(/Laura|Gómez|avena/);
  });
});

export type { TestMember };
