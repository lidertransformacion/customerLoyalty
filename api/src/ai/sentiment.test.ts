import { describe, expect, it } from "vitest";

import { AI_FEEDBACK_SUMMARY_MAX_LENGTH } from "@/src/data/rules";

import { FALLBACK_BETA } from "./claude";
import { fitText, parseSentiment, sentimentRequest, SENTIMENT_SYSTEM } from "./sentiment";

describe("parseSentiment: the model's answer checked again", () => {
  const good = { sentiment: "negative", score: -0.8, topics: ["preparacion", "servicio"], urgency: "repair", summary: "El cliente recibió leche entera en vez de avena." };

  it("accepts a well formed answer", () => {
    expect(parseSentiment(JSON.stringify(good))).toEqual(good);
  });

  it("keeps only known topics, at most four, no repeats; clamps the score", () => {
    const parsed = parseSentiment(JSON.stringify({ ...good, score: -7, topics: ["sabor", "sabor", "parking", "precio", "app", "limpieza", "ambiente"] }));
    expect(parsed?.topics).toEqual(["sabor", "precio", "app", "limpieza"]);
    expect(parsed?.score).toBe(-1);
  });

  it("fits a long summary and removes the scrubbing marks from it", () => {
    const parsed = parseSentiment(JSON.stringify({ ...good, summary: `Llamar al [número] ${"palabra ".repeat(40)}` }));
    expect(parsed!.summary.length).toBeLessThanOrEqual(AI_FEEDBACK_SUMMARY_MAX_LENGTH);
    expect(parsed!.summary).not.toContain("[número]");
    expect(parsed!.summary.endsWith("…")).toBe(true);
  });

  it("refuses what is not JSON, a wrong enum or an empty summary", () => {
    expect(parseSentiment("not json")).toBeNull();
    expect(parseSentiment(JSON.stringify({ ...good, sentiment: "angry" }))).toBeNull();
    expect(parseSentiment(JSON.stringify({ ...good, urgency: "now" }))).toBeNull();
    expect(parseSentiment(JSON.stringify({ ...good, summary: "  " }))).toBeNull();
    expect(parseSentiment(JSON.stringify({ sentiment: "neutral" }))).toBeNull();
  });
});

describe("sentimentRequest", () => {
  it("is one small structured call: Opus 5.5, effort low, the fallback opted in, the system prompt cached, no thinking switch", () => {
    const request = sentimentRequest({ rating: 2, subject: "order", scrubbedComment: "frío" });
    expect(request.model).toBe("claude-opus-5-5");
    expect(request.output_config?.effort).toBe("low");
    expect(request.output_config?.format?.type).toBe("json_schema");
    expect(request.betas).toEqual([FALLBACK_BETA]);
    expect(request.fallbacks).toBe("default");
    expect(request).not.toHaveProperty("thinking");
    expect(request).not.toHaveProperty("temperature");
    expect(request).not.toHaveProperty("tool_choice");
    expect(request.system).toEqual([{ type: "text", text: SENTIMENT_SYSTEM, cache_control: { type: "ephemeral" } }]);
    expect(JSON.parse(request.messages[0]!.content as string)).toEqual({ estrellas: 2, visita: "order", comentario: "frío" });
  });

  it("the system prompt is long enough to be cached and the same every time", () => {
    // 512 tokens is roughly 1.500 characters of Spanish
    expect(SENTIMENT_SYSTEM.length).toBeGreaterThan(2000);
    expect(sentimentRequest({ rating: 5, subject: "purchase", scrubbedComment: "a" }).system).toEqual(sentimentRequest({ rating: 1, subject: "order", scrubbedComment: "b" }).system);
  });
});

describe("fitText", () => {
  it("cuts at a word and marks the cut", () => {
    expect(fitText("uno dos tres cuatro", 10)).toBe("uno dos…");
    expect(fitText("corto", 10)).toBe("corto");
  });
});
