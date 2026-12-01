import { existsSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

import { describe, expect, it } from "vitest";

import { TASTE_PICK_REASONS, TASTE_QUESTIONS, TASTE_QUIZ } from "@/src/contract/api";
import { daySlot, rankTastePicks, scoreItem, TASTE_ITEM_NAMES, TASTE_ITEMS, tasteLineOf } from "@/src/data/taste";
import { copy } from "@/src/i18n/strings";

import { catalogFor } from "./catalog";
import "./colombia";
import { usageEvent } from "./events";
import {
  answeredCount,
  answersFrom,
  choose,
  currentQuestion,
  progressOf,
  quizReducer,
  quizStart,
  requestOf,
  visibleQuestions,
  type QuizAction,
  type QuizState,
} from "./taste-quiz";
import {
  bannerDue,
  bannerShown,
  emptyMemory,
  memoryFrom,
  notNow,
  otherSheetShown,
  sessionStarted,
  sheetDue,
  sheetShown,
  type PromptMemory,
} from "./taste-prompt";
import { answerImage, quizImages, resolvePicks } from "./taste-visuals";

const PUBLIC = fileURLToPath(new URL("../../public", import.meta.url));

function run(state: QuizState, ...actions: QuizAction[]): QuizState {
  return actions.reduce(quizReducer, state);
}

describe("the quiz as a state machine", () => {
  it("asks for the permission first when it is missing, and leaves on «Ahora no» or back", () => {
    const start = quizStart({ consent: false, stored: [] });
    expect(start.phase).toBe("consent");
    expect(currentQuestion(start)).toBeNull();
    expect(run(start, { type: "back" }).phase).toBe("closed");
    expect(run(start, { type: "close" }).phase).toBe("closed");
    // nothing can be chosen before the permission
    expect(run(start, { type: "choose", question: "drink", answer: "cold" }).answers).toEqual({});
    const asked = run(start, { type: "consented" });
    expect(asked.phase).toBe("question");
    expect(currentQuestion(asked)).toBe("drink");
  });

  it("goes one question at a time, back and skip on each step, then saves, and the bar fills", () => {
    let state = quizStart({ consent: true, stored: [] });
    expect(progressOf(state)).toEqual({ step: 1, total: 7, ratio: 0 });
    state = run(state, { type: "choose", question: "drink", answer: "cold" }, { type: "choose", question: "drink", answer: "with_milk" }, { type: "next" });
    expect(currentQuestion(state)).toBe("milk");
    state = run(state, { type: "choose", question: "milk", answer: "oat" }, { type: "next" });
    expect(currentQuestion(state)).toBe("food");
    state = run(state, { type: "back" });
    expect(currentQuestion(state)).toBe("milk");
    expect(state.direction).toBe(-1);
    state = run(state, { type: "next" }, { type: "skip" });
    expect(currentQuestion(state)).toBe("profile");
    expect(state.answers.food).toBeUndefined();
    state = run(state, { type: "choose", question: "profile", answer: "paz" }, { type: "next" }, { type: "skip" }, { type: "skip" });
    expect(currentQuestion(state)).toBe("interests");
    expect(progressOf(state).step).toBe(7);
    state = run(state, { type: "choose", question: "interests", answer: "releases" }, { type: "next" });
    expect(state.phase).toBe("saving");
    expect(progressOf(state).ratio).toBe(1);
    expect(requestOf(state.answers)).toEqual([
      { question: "drink", answer: "with_milk" },
      { question: "drink", answer: "cold" },
      { question: "milk", answer: "oat" },
      { question: "profile", answer: "paz" },
      { question: "interests", answer: "releases" },
    ]);
    expect(answeredCount(state.answers)).toBe(4);
    // a failure can be retried or taken back to the last question
    const failed = run(state, { type: "failed" });
    expect(failed.phase).toBe("failed");
    expect(run(failed, { type: "retry" }).phase).toBe("saving");
    expect(currentQuestion(run(failed, { type: "back" }))).toBe("interests");
    expect(run(state, { type: "saved" }).phase).toBe("done");
  });

  it("one-answer questions replace, multi-choice toggles, and «solo café» / «no preparo» stand alone", () => {
    expect(choose({ milk: ["oat"] }, "milk", "almond")).toEqual({ milk: ["almond"] });
    expect(choose({ drink: ["cold"] }, "drink", "espresso")).toEqual({ drink: ["espresso", "cold"] });
    expect(choose({ drink: ["cold"] }, "drink", "cold")).toEqual({});
    expect(choose({ food: ["cake", "eggs"] }, "food", "just_coffee")).toEqual({ food: ["just_coffee"] });
    expect(choose({ food: ["just_coffee"] }, "food", "eggs")).toEqual({ food: ["eggs"] });
    expect(choose({ home_brew: ["pour_over"] }, "home_brew", "none")).toEqual({ home_brew: ["none"] });
    // an answer the question does not have changes nothing
    expect(choose({}, "milk", "cold")).toEqual({});
  });

  it("skips the milk when nothing chosen takes milk, and never sends an answer of a hidden question", () => {
    expect(visibleQuestions({ drink: ["espresso", "filter"] })).not.toContain("milk");
    expect(visibleQuestions({ drink: ["filter", "cold"] })).toContain("milk");
    expect(visibleQuestions({})).toHaveLength(TASTE_QUIZ.length);
    let state = quizStart({ consent: true, stored: [] });
    state = run(state, { type: "choose", question: "drink", answer: "filter" }, { type: "next" });
    expect(currentQuestion(state)).toBe("food");
    expect(progressOf(state).total).toBe(6);
    expect(requestOf({ drink: ["filter"], milk: ["oat"] })).toEqual([{ question: "drink", answer: "filter" }]);
  });

  it("starts from the answers on file, without the first design's questions", () => {
    const stored = answersFrom([
      { question: "drink", answer: "cold" },
      { question: "drink", answer: "espresso" },
      { question: "flavour", answer: "fruity" },
    ]);
    expect(stored).toEqual({ drink: ["espresso", "cold"] });
  });

  it("only the current question can be answered", () => {
    const state = quizStart({ consent: true, stored: [] });
    expect(run(state, { type: "choose", question: "milk", answer: "oat" }).answers).toEqual({});
  });
});

describe("how often Home offers it", () => {
  const today = "2026-12-10";
  const visited = (changes: Partial<PromptMemory> = {}): PromptMemory => ({ ...sessionStarted(sessionStarted(emptyMemory("m-1"))), ...changes });
  const input = (memory: PromptMemory, extra: Partial<{ flagOn: boolean; answered: boolean; today: string }> = {}) => ({ flagOn: true, answered: false, memory, today, ...extra });

  it("never on the first visit, never with the switch off, never after answering", () => {
    const first = sessionStarted(emptyMemory("m-1"));
    expect(bannerDue(input(first))).toBe(false);
    expect(sheetDue(input(first))).toBe(false);
    expect(bannerDue(input(visited()))).toBe(true);
    expect(bannerDue(input(visited(), { flagOn: false }))).toBe(false);
    expect(bannerDue(input(visited(), { answered: true }))).toBe(false);
    expect(sheetDue(input(visited({ bannerDay: "2026-12-01" }), { answered: true }))).toBe(false);
  });

  it("the banner stays the day it appeared until «Ahora no», then rests three days", () => {
    let memory = bannerShown(visited(), today);
    expect(bannerDue(input(memory))).toBe(true);
    memory = notNow(memory, today, "banner");
    expect(bannerDue(input(memory))).toBe(false);
    expect(bannerDue(input(memory, { today: "2026-12-11" }))).toBe(false);
    expect(bannerDue(input(memory, { today: "2026-12-12" }))).toBe(false);
    expect(bannerDue(input(memory, { today: "2026-12-13" }))).toBe(true);
    // ignored without «Ahora no»: it still rests three days from the day it appeared
    const ignored = bannerShown(visited(), today);
    expect(bannerDue(input(ignored, { today: "2026-12-11" }))).toBe(false);
  });

  it("stops for good after three «Ahora no», banner and sheet together", () => {
    let memory = visited();
    memory = notNow(memory, "2026-12-01", "banner");
    memory = notNow(memory, "2026-12-04", "sheet");
    expect(bannerDue(input(memory))).toBe(true);
    memory = notNow(memory, "2026-12-07", "banner");
    expect(bannerDue(input(memory))).toBe(false);
    expect(sheetDue(input(memory))).toBe(false);
    expect(bannerDue(input(memory, { today: "2027-03-01" }))).toBe(false);
  });

  it("the sheet: at most once a week, never the day of the banner or the day after, never the day of another sheet", () => {
    // the banner appeared two days ago and rests: the sheet's turn
    const resting = visited({ bannerDay: "2026-12-08" });
    expect(bannerDue(input(resting))).toBe(false);
    expect(sheetDue(input(resting))).toBe(true);
    expect(sheetDue(input(visited({ bannerDay: "2026-12-09" })))).toBe(false);
    expect(sheetDue(input(otherSheetShown(resting, today)))).toBe(false);
    const shown = sheetShown(resting, today);
    expect(sheetDue(input(shown))).toBe(false);
    // and the banner does not come back on the day the sheet opened
    expect(bannerDue(input(sheetShown(visited({ bannerDay: "2026-12-01" }), today)))).toBe(false);
    expect(sheetDue(input(visited({ bannerDay: "2026-12-12", sheetDay: "2026-12-10" }), { today: "2026-12-14" }))).toBe(false);
    expect(sheetDue(input(visited({ bannerDay: "2026-12-12", sheetDay: "2026-12-07" }), { today: "2026-12-14" }))).toBe(true);
  });

  it("reads back only this member's memory, and survives anything storage hands back", () => {
    expect(memoryFrom(null, "m-1")).toEqual(emptyMemory("m-1"));
    expect(memoryFrom("garbage", "m-1")).toEqual(emptyMemory("m-1"));
    expect(memoryFrom({ ...visited(), memberId: "m-2" }, "m-1")).toEqual(emptyMemory("m-1"));
    expect(memoryFrom({ memberId: "m-1", sessions: -3, notNow: "x", bannerDay: "ayer" }, "m-1")).toEqual(emptyMemory("m-1"));
    expect(memoryFrom(visited({ notNow: 2 }), "m-1").notNow).toBe(2);
  });
});

describe("the ranking, against the menu the app serves", () => {
  const catalog = catalogFor("bogota");

  it("every line the engine knows is a line of the Colombian menu, with a price or «Pregunta en la barra»", () => {
    const ids = new Set(catalog.items.map((item) => item.id));
    for (const item of TASTE_ITEMS) expect(ids.has(item.id), item.id).toBe(true);
    expect(new Set(TASTE_ITEMS.map((item) => item.id)).size).toBe(TASTE_ITEMS.length);
  });

  it("schema 6: the names the AI catalogue and Insights print are the menu's (the product name, before the size)", () => {
    const byId = new Map(catalog.items.map((item) => [item.id, item]));
    for (const item of TASTE_ITEMS) {
      const name = TASTE_ITEM_NAMES[item.id];
      expect(name, item.id).toBeTruthy();
      const menuName = byId.get(item.id)!.name.split(" · ")[0]!.toLowerCase();
      expect(name!.toLowerCase().startsWith(menuName) || menuName.startsWith(name!.split(" · ")[0]!.toLowerCase()), `${item.id}: ${name} / ${menuName}`).toBe(true);
    }
    // every size of a line folds into it
    for (const item of catalog.items) {
      const line = tasteLineOf(item.id);
      if (line) expect(TASTE_ITEMS.some((known) => known.id === line), item.id).toBe(true);
    }
  });

  it("every reason has words, in both languages' source, and every answer a label", () => {
    for (const reason of TASTE_PICK_REASONS) expect(copy.taste.reasons[reason], reason).toBeTruthy();
    for (const question of TASTE_QUIZ) {
      expect(copy.taste.questions[question].title).toBeTruthy();
      for (const answer of TASTE_QUESTIONS[question]) expect((copy.taste.answers[question] as Record<string, { label: string }>)[answer]?.label, `${question}.${answer}`).toBeTruthy();
    }
  });

  it("every picture of the quiz is a file the app serves", () => {
    for (const src of quizImages()) expect(existsSync(`${PUBLIC}${src}`), src).toBe(true);
    expect(answerImage("milk", "oat")).toBeNull();
  });

  it("explains itself: a cold-coffee person gets cold drinks first, a sweet bite second, a bag for their V60", () => {
    const answers = [
      { question: "drink", answer: "cold" },
      { question: "food", answer: "cake" },
      { question: "home_brew", answer: "pour_over" },
      { question: "profile", answer: "paz" },
    ] as const;
    const picks = rankTastePicks(answers, "afternoon");
    expect(picks[0]?.reason).toBe("cold");
    expect(picks[1]?.reason).toBe("sweet");
    expect(picks.some((pick) => pick.reason === "home_pour_over")).toBe(true);
    expect(picks.length).toBeLessThanOrEqual(8);
    // two of a kind at most: the row reads like a menu
    const kinds = picks.map((pick) => TASTE_ITEMS.find((item) => item.id === pick.itemId)!).map((item) => item.drink ?? item.food ?? item.group);
    for (const kind of new Set(kinds)) expect(kinds.filter((k) => k === kind).length).toBeLessThanOrEqual(2);
    expect(picks.filter((pick) => TASTE_ITEMS.find((item) => item.id === pick.itemId)?.group === "home")).toHaveLength(1);
    // all resolve to lines of the menu
    expect(resolvePicks(picks, catalog.items)).toHaveLength(picks.length);
  });

  it("listens to «sin leche», «solo café» and «no preparo», and to the hour", () => {
    const noMilk = rankTastePicks([{ question: "drink", answer: "with_milk" }, { question: "drink", answer: "espresso" }, { question: "milk", answer: "none" }], "morning");
    expect(noMilk.length).toBeGreaterThan(0);
    expect(noMilk.every((pick) => !TASTE_ITEMS.find((item) => item.id === pick.itemId)?.milk)).toBe(true);
    const plain = rankTastePicks([{ question: "drink", answer: "filter" }, { question: "food", answer: "just_coffee" }, { question: "home_brew", answer: "none" }], "midday");
    expect(plain.every((pick) => TASTE_ITEMS.find((item) => item.id === pick.itemId)?.group === "drink")).toBe(true);
    const eggs = TASTE_ITEMS.find((item) => item.id === "co-huevos-turcos")!;
    const morning = scoreItem(eggs, [{ question: "food", answer: "eggs" }, { question: "moment", answer: "morning" }], "morning");
    const night = scoreItem(eggs, [{ question: "food", answer: "eggs" }, { question: "moment", answer: "morning" }], "evening");
    expect(morning!.score).toBeGreaterThan(night!.score);
    expect(daySlot(7)).toBe("morning");
    expect(daySlot(13)).toBe("midday");
    expect(daySlot(17)).toBe("afternoon");
    expect(daySlot(21)).toBe("evening");
  });

  it("nothing to rank without answers, and nothing that scores nothing", () => {
    expect(rankTastePicks([], "morning")).toEqual([]);
    expect(rankTastePicks([{ question: "interests", answer: "events" }], "evening")).toEqual([]);
  });

  it("reads the first design's three questions too, a little softer", () => {
    const picks = rankTastePicks([{ question: "coffee_style", answer: "with_milk" }, { question: "pairing", answer: "sweet" }], "afternoon");
    expect(picks.some((pick) => pick.reason === "with_milk")).toBe(true);
    expect(picks.some((pick) => pick.reason === "sweet")).toBe(true);
  });
});

describe("what a search tells the house", () => {
  it("only the house's ids and counts: never a word typed", () => {
    const id = "6f1c2c1e-7c55-4a4f-9a51-3b1b8c0b2a10";
    const event = usageEvent({ type: "search", surface: "/menu", section: "menu", itemId: "co-cold-brew-en-lata", props: { results: 3, found: true } }, id, "2026-12-01T12:00:00.000Z");
    expect(event).toEqual({ id, type: "search", at: "2026-12-01T12:00:00.000Z", surface: "/menu", section: "menu", itemId: "co-cold-brew-en-lata", props: { results: 3, found: true } });
    // a number the size of a cedula and a key that is not ours are dropped
    const bad = usageEvent({ type: "search", props: { results: 1_032_456_789, "mi término": 1 } as Record<string, number> }, id, "2026-12-01T12:00:00.000Z");
    expect(bad?.props).toBeUndefined();
  });
});
