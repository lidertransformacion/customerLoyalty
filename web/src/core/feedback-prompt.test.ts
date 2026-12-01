import { describe, expect, it } from "vitest";

import type { FeedbackDue } from "@/src/contract/api";

import { emptyFeedbackMemory, feedbackDueNow, feedbackMemoryFrom, feedbackShown, VISIT_HOURS, type FeedbackPromptInput } from "./feedback-prompt";

const now = Date.parse("2026-11-30T15:00:00Z");
const due: FeedbackDue = { subject: "order", subjectId: "order-1", storeId: "calle-93", storeName: "Calle 93", at: "2026-11-30T14:50:00Z" };

function input(over: Partial<FeedbackPromptInput> = {}): FeedbackPromptInput {
  return { flagOn: true, due, memory: emptyFeedbackMemory("m1"), otherSheet: false, justJoined: false, now, ...over };
}

describe("feedbackDueNow: when Home asks «¿Cómo estuvo?»", () => {
  it("asks when something is due, the switch is on and nothing else is on screen", () => {
    expect(feedbackDueNow(input())).toBe(true);
  });

  it("never with the switch off, nothing due, another sheet open or right after signing up", () => {
    expect(feedbackDueNow(input({ flagOn: false }))).toBe(false);
    expect(feedbackDueNow(input({ due: null }))).toBe(false);
    expect(feedbackDueNow(input({ otherSheet: true }))).toBe(false);
    expect(feedbackDueNow(input({ justJoined: true }))).toBe(false);
  });

  it("at most once per visit: after it was shown, nothing for three hours, even for another order", () => {
    const shown = feedbackShown(emptyFeedbackMemory("m1"), "order-1", now);
    const other: FeedbackDue = { ...due, subjectId: "purchase-9", subject: "purchase" };
    expect(feedbackDueNow(input({ memory: shown, due: other, now: now + 60_000 }))).toBe(false);
    expect(feedbackDueNow(input({ memory: shown, due: other, now: now + (VISIT_HOURS * 3_600_000 - 1) }))).toBe(false);
    expect(feedbackDueNow(input({ memory: shown, due: other, now: now + VISIT_HOURS * 3_600_000 }))).toBe(true);
  });

  it("each order or purchase once on this phone, answered or not", () => {
    const shown = feedbackShown(emptyFeedbackMemory("m1"), "order-1", now);
    expect(feedbackDueNow(input({ memory: shown, now: now + 10 * 3_600_000 }))).toBe(false);
  });
});

describe("the memory", () => {
  it("reads back only this member's, well formed, and starts over otherwise", () => {
    expect(feedbackMemoryFrom({ memberId: "m1", asked: ["a", 3, "b"], shownAt: 5 }, "m1")).toEqual({ memberId: "m1", asked: ["a", "b"], shownAt: 5 });
    expect(feedbackMemoryFrom({ memberId: "m2", asked: ["a"], shownAt: 5 }, "m1")).toEqual(emptyFeedbackMemory("m1"));
    expect(feedbackMemoryFrom("junk", "m1")).toEqual(emptyFeedbackMemory("m1"));
    expect(feedbackMemoryFrom({ memberId: "m1", asked: "a", shownAt: "x" }, "m1")).toEqual(emptyFeedbackMemory("m1"));
  });

  it("keeps a bounded list of asked ids, without repeats", () => {
    let memory = emptyFeedbackMemory("m1");
    for (let i = 0; i < 40; i += 1) memory = feedbackShown(memory, `id-${i}`, now);
    memory = feedbackShown(memory, "id-39", now);
    expect(memory.asked).toHaveLength(30);
    expect(memory.asked.at(-1)).toBe("id-39");
  });
});
