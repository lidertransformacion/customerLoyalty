import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { TASTE_PICK_REASONS, type AdminCompositionResponse, type HomeDocument, type MemberSessionResponse, type TasteAnswersResponse } from "@/src/contract/api";
import { SMALL_GROUP } from "@/src/data/rules";
import { TASTE_ITEMS } from "@/src/data/taste";

import { suppressTastes } from "../../src/domain/analytics";
import { businessSlot } from "../../src/domain/picks";
import { createTestApp, type TestApp } from "../helpers/app";
import { grantConsent, makeMember, makePolicy, makeStaff, memberClient, setFlag, staffClient } from "../helpers/factories";

/**
 * «Déjanos conocerte» (schema 5): several answers per question, the strict lists, the consent
 * gate, the erasure, Home's picks with their reasons, and the admin's sums.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePolicy(t, "test-1");
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "taste_questions", true);
});

/** Moves the app's clock to a time of 3 December 2026 in Bogotá (UTC−5). */
function at(bogotaHour: number): void {
  t.clock.reset();
  const target = Date.UTC(2026, 11, 3, bogotaHour + 5, 15);
  t.clock.advance(target - t.clock.now().getTime());
}

async function answering() {
  const member = await makeMember(t);
  await grantConsent(t, member.row.id, "personalisation");
  return { member, browser: await memberClient(t, member.row.id) };
}

const ICED = [
  { question: "drink", answer: "cold" },
  { question: "drink", answer: "with_milk" },
  { question: "milk", answer: "oat" },
  { question: "food", answer: "cake" },
  { question: "profile", answer: "paz" },
  { question: "moment", answer: "afternoon" },
  { question: "home_brew", answer: "pour_over" },
  { question: "interests", answer: "releases" },
  { question: "interests", answer: "tastings" },
];

describe("PUT /me/taste-answers, schema 5", () => {
  it("takes several answers to a multi-choice question, one row each, and gives them back in the quiz's order", async () => {
    const { member, browser } = await answering();
    const res = await browser.put<TasteAnswersResponse>("/me/taste-answers", { answers: [...ICED].reverse() });
    expect(res.status).toBe(200);
    expect(res.body.answers.map((row) => `${row.question}:${row.answer}`)).toEqual([
      "drink:with_milk",
      "drink:cold",
      "milk:oat",
      "food:cake",
      "profile:paz",
      "moment:afternoon",
      "home_brew:pour_over",
      "interests:tastings",
      "interests:releases",
    ]);
    expect(await t.db.selectFrom("taste_answers").select("answer").where("member_id", "=", member.row.id).execute()).toHaveLength(9);

    // the audit line names the questions once each, never an answer
    const line = await t.db.selectFrom("audit_log").select("details").where("action", "=", "member.taste_answers_set").where("actor_id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(line.details).toEqual({ answered: ["interests", "home_brew", "moment", "profile", "food", "milk", "drink"] });
    expect(JSON.stringify(line.details)).not.toContain("oat");

    // a second answer replaces the whole set
    const again = await browser.put<TasteAnswersResponse>("/me/taste-answers", { answers: [{ question: "drink", answer: "filter" }] });
    expect(again.body.answers.map((row) => row.answer)).toEqual(["filter"]);
  });

  it("refuses an answer of another question, a one-answer question twice, an answer twice, and «solo café» with anything else", async () => {
    const { member, browser } = await answering();
    const bad: unknown[] = [
      { answers: [{ question: "drink", answer: "oat" }] },
      { answers: [{ question: "milk", answer: "cold" }] },
      { answers: [{ question: "milk", answer: "oat" }, { question: "milk", answer: "almond" }] },
      { answers: [{ question: "profile", answer: "paz" }, { question: "profile", answer: "rock" }] },
      { answers: [{ question: "drink", answer: "cold" }, { question: "drink", answer: "cold" }] },
      { answers: [{ question: "food", answer: "just_coffee" }, { question: "food", answer: "cake" }] },
      { answers: [{ question: "home_brew", answer: "pour_over" }, { question: "home_brew", answer: "none" }] },
      { answers: [{ question: "interests", answer: "salsa" }] },
      { answers: [{ question: "drink", answer: "COLD" }] },
      { answers: [{ question: "drink", answer: ["cold", "filter"] }] },
      { answers: Array.from({ length: 60 }, () => ({ question: "drink", answer: "cold" })) },
    ];
    for (const body of bad) {
      const res = await browser.put("/me/taste-answers", body);
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    expect(await t.db.selectFrom("taste_answers").select("answer").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("the table itself refuses an answer that is not its question's (0005)", async () => {
    const member = await makeMember(t);
    await expect(t.db.insertInto("taste_answers").values({ member_id: member.row.id, question: "milk", answer: "cold" }).execute()).rejects.toThrow(/taste_answers_pair_check/);
    await t.db.insertInto("taste_answers").values({ member_id: member.row.id, question: "drink", answer: "cold" }).execute();
    await t.db.insertInto("taste_answers").values({ member_id: member.row.id, question: "drink", answer: "filter" }).execute();
    await expect(t.db.insertInto("taste_answers").values({ member_id: member.row.id, question: "drink", answer: "cold" }).execute()).rejects.toThrow(/taste_answers_pkey/);
  });

  it("without the personalisation consent: 422, nothing kept; the quiz is still offered (it asks for the consent first)", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).toContain("taste_questions");
    const res = await browser.put("/me/taste-answers", { answers: ICED });
    expect(res.status).toBe(422);
    expect(res.error?.code).toBe("consent_required");
    expect(await t.db.selectFrom("taste_answers").select("answer").where("member_id", "=", member.row.id).execute()).toHaveLength(0);

    await browser.put("/me/consents/personalisation", { granted: true });
    expect((await browser.put("/me/taste-answers", { answers: ICED })).status).toBe(200);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).not.toContain("taste_questions");
  });

  it("withdrawing personalisation erases every answer, and Home stops being personal", async () => {
    const { member, browser } = await answering();
    await browser.put("/me/taste-answers", { answers: ICED });
    expect((await browser.get<HomeDocument>("/me/home")).body.personalised).toBe(true);

    const off = await browser.put("/me/consents/personalisation", { granted: false });
    expect(off.status).toBe(200);
    expect(await t.db.selectFrom("taste_answers").select("answer").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home).toMatchObject({ personalised: false, picks: [], tasteAnswers: [] });
    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "member.consent_changed").where("actor_id", "=", member.row.id).orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ purpose: "personalisation", granted: false, tasteAnswersRemoved: 9 });
  });

  it("an empty list erases them", async () => {
    const { member, browser } = await answering();
    await browser.put("/me/taste-answers", { answers: ICED });
    expect((await browser.put<TasteAnswersResponse>("/me/taste-answers", { answers: [] })).body.answers).toEqual([]);
    expect(await t.db.selectFrom("taste_answers").select("answer").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });
});

describe("GET /me/home picks, schema 5", () => {
  it("are empty and not personal with no answers, without the consent, or with the switch off", async () => {
    const { browser } = await answering();
    expect((await browser.get<HomeDocument>("/me/home")).body).toMatchObject({ picks: [], personalised: false });

    await browser.put("/me/taste-answers", { answers: ICED });
    await setFlag(t, "taste_questions", false);
    expect((await browser.get<HomeDocument>("/me/home")).body).toMatchObject({ picks: [], personalised: false });
  });

  it("an afternoon member who likes it cold, with milk and cake: iced drinks first, each with its reason and source", async () => {
    at(16);
    const { browser } = await answering();
    await browser.put("/me/taste-answers", { answers: ICED });
    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.personalised).toBe(true);
    expect(home.picks.length).toBeGreaterThanOrEqual(3);
    expect(home.picks.length).toBeLessThanOrEqual(8);
    const known = new Set(TASTE_ITEMS.map((item) => item.id));
    for (const pick of home.picks) {
      expect(known.has(pick.itemId)).toBe(true);
      expect(TASTE_PICK_REASONS as readonly string[]).toContain(pick.reason);
      expect(pick.source).toBe("rules");
    }
    // drink, food, drink, bag: the first three already read like a visit
    const [first, second] = home.picks;
    expect(TASTE_ITEMS.find((item) => item.id === first?.itemId)?.drink).toBe("cold");
    expect(first?.reason).toBe("cold");
    expect(TASTE_ITEMS.find((item) => item.id === second?.itemId)?.food).toBe("cake");
    expect(second?.reason).toBe("sweet");
    // a bag for the V60 at home, said so
    expect(home.picks.some((pick) => pick.reason === "home_pour_over")).toBe(true);
    // never a hot milk drink when it is cold they asked for? still allowed with milk; never a plain espresso
    expect(home.picks.some((pick) => pick.itemId === "co-espresso")).toBe(false);
  });

  it("the hour moves them: a morning person is offered eggs first in the morning and cake first at night; no plate to someone who wants just coffee", async () => {
    const answers = [
      { question: "drink", answer: "filter" },
      { question: "food", answer: "eggs" },
      { question: "food", answer: "cake" },
      { question: "moment", answer: "morning" },
      { question: "home_brew", answer: "none" },
    ];
    at(8);
    expect(businessSlot(t.clock.now())).toBe("morning");
    const { browser } = await answering();
    await browser.put("/me/taste-answers", { answers });
    const morning = (await browser.get<HomeDocument>("/me/home")).body.picks;
    expect(morning.some((pick) => pick.reason === "morning" || pick.reason === "savoury")).toBe(true);
    expect(morning.some((pick) => TASTE_ITEMS.find((item) => item.id === pick.itemId)?.food === "eggs")).toBe(true);
    // «no preparo»: no bag
    expect(morning.some((pick) => TASTE_ITEMS.find((item) => item.id === pick.itemId)?.group === "home")).toBe(false);

    at(20);
    const evening = (await browser.get<HomeDocument>("/me/home")).body.picks;
    // the evening asks differently: no «para tu café de la mañana», and the row is not the morning's
    expect(evening.some((pick) => pick.reason === "morning")).toBe(false);
    const firstFood = (picks: typeof morning) => TASTE_ITEMS.find((item) => item.group === "food" && picks.some((pick) => pick.itemId === item.id) && item.id === picks.find((p) => TASTE_ITEMS.find((i) => i.id === p.itemId)?.group === "food")?.itemId)?.food;
    // eggs lead in the morning, cake at night
    expect(firstFood(morning)).toBe("eggs");
    expect(firstFood(evening)).toBe("cake");

    await browser.put("/me/taste-answers", { answers: [{ question: "drink", answer: "filter" }, { question: "food", answer: "just_coffee" }] });
    const plain = (await browser.get<HomeDocument>("/me/home")).body.picks;
    expect(plain.length).toBeGreaterThan(0);
    expect(plain.every((pick) => TASTE_ITEMS.find((item) => item.id === pick.itemId)?.group !== "food")).toBe(true);
  });
});

describe("the admin's «Gustos»", () => {
  it("suppressTastes: nothing under 5 members, no cell of 1 to 4, and a one-answer question's respondents are the cells shown", () => {
    expect(suppressTastes({ enabled: true, members: SMALL_GROUP - 1, respondents: { drink: 4 }, counts: [{ question: "drink", answer: "cold", members: 4 }] })).toEqual({
      enabled: true,
      members: 4,
      sufficient: false,
      questions: [],
    });
    const result = suppressTastes({
      enabled: true,
      members: 12,
      respondents: { drink: 12, milk: 11, profile: 3 },
      counts: [
        { question: "drink", answer: "cold", members: 9 },
        { question: "drink", answer: "filter", members: 2 },
        { question: "drink", answer: "with_milk", members: 7 },
        { question: "milk", answer: "oat", members: 8 },
        { question: "milk", answer: "none", members: 3 },
        { question: "profile", answer: "paz", members: 3 },
      ],
    });
    expect(result.sufficient).toBe(true);
    // a question fewer than 5 answered is left out
    expect(result.questions.map((q) => q.question)).toEqual(["drink", "milk"]);
    const drink = result.questions[0]!;
    expect(drink).toMatchObject({ multi: true, respondents: 12, folded: true });
    expect(drink.cells.find((cell) => cell.answer === "filter")).toEqual({ answer: "filter", count: null, share: null });
    expect(drink.cells.find((cell) => cell.answer === "cold")).toEqual({ answer: "cold", count: 9, share: 9 / 12 });
    const milk = result.questions[1]!;
    // 11 answered, 3 of them in a hidden group: the screen says 8, so nothing can be subtracted
    expect(milk).toMatchObject({ multi: false, respondents: 8, folded: true });
    for (const question of result.questions) for (const cell of question.cells) expect(cell.count === null || cell.count === 0 || cell.count >= SMALL_GROUP).toBe(true);
  });

  it("the panel sums the answers of every live member, and only the admin sees them", async () => {
    for (let i = 0; i < 6; i += 1) {
      const { browser } = await answering();
      await browser.put("/me/taste-answers", { answers: i < 5 ? ICED : [{ question: "drink", answer: "espresso" }] });
    }
    const admin = await makeStaff(t, { role: "admin" });
    const panel = await staffClient(t, admin.row.id, null);
    const res = await panel.get<AdminCompositionResponse>("/admin/analytics/members");
    expect(res.status).toBe(200);
    const tastes = res.body.tastes!;
    expect(tastes.enabled).toBe(true);
    expect(tastes.members).toBeGreaterThanOrEqual(6);
    const drink = tastes.questions.find((q) => q.question === "drink");
    expect(drink?.cells.find((cell) => cell.answer === "cold")?.count).toBeGreaterThanOrEqual(5);
    // the one espresso is a group of one: never shown
    const espresso = drink?.cells.find((cell) => cell.answer === "espresso");
    expect(espresso?.count === null || (espresso?.count ?? 0) >= SMALL_GROUP).toBe(true);
    // no id, no name: only questions, answers and numbers
    expect(JSON.stringify(tastes)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

    const cashier = await makeStaff(t, { role: "cashier" });
    expect((await (await staffClient(t, cashier.row.id)).get("/admin/analytics/members")).status).toBe(403);
    const member = await makeMember(t);
    expect((await (await memberClient(t, member.row.id)).get("/admin/analytics/members")).status).toBe(401);
  });
});
