import { describe, expect, it } from "vitest";

import { badRequest, overloaded, rateLimited } from "../../test/helpers/claude";
import { answerText, ClaudeCallError, estimateCostUsd, failureOf, withRetry } from "./claude";

const instant = async () => undefined;

describe("withRetry", () => {
  it("retries a 429 and a 529 with backoff, then answers", async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw rateLimited();
        if (calls === 2) throw overloaded();
        return "ok";
      },
      { sleep: async (ms) => void waits.push(ms), baseDelayMs: 100 },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(waits).toHaveLength(2);
    expect(waits[1]!).toBeGreaterThanOrEqual(200);
  });

  it("does not retry a 400, and says why in a code", async () => {
    let calls = 0;
    const error = await withRetry(
      async () => {
        calls += 1;
        throw badRequest();
      },
      { sleep: instant },
    ).catch((caught: unknown) => caught);
    expect(calls).toBe(1);
    expect(error).toBeInstanceOf(ClaudeCallError);
    expect((error as ClaudeCallError).failure).toBe("bad_request");
  });

  it("gives up after the attempts", async () => {
    let calls = 0;
    const error = await withRetry(
      async () => {
        calls += 1;
        throw rateLimited();
      },
      { sleep: instant, attempts: 3 },
    ).catch((caught: unknown) => caught);
    expect(calls).toBe(3);
    expect((error as ClaudeCallError).failure).toBe("rate_limited");
  });

  it("names failures by type, never by message", () => {
    expect(failureOf(rateLimited())).toBe("rate_limited");
    expect(failureOf(overloaded())).toBe("overloaded");
    expect(failureOf(new Error("boom"))).toBe("unknown");
  });
});

describe("estimateCostUsd", () => {
  it("prices Opus 5.5 at $4 / $20 per million, cache reads at $0.20, and halves a batch", () => {
    const tokens = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheWriteTokens: 0, cacheReadTokens: 1_000_000 };
    expect(estimateCostUsd("claude-opus-5-5", tokens)).toBeCloseTo(24.2, 6);
    expect(estimateCostUsd("claude-opus-5-5", tokens, { batch: true })).toBeCloseTo(12.1, 6);
  });

  it("prices an unknown model (a fallback) as the dearest known, never lower", () => {
    const tokens = { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    expect(estimateCostUsd("claude-something-new", tokens)).toBe(5);
  });
});

describe("answerText", () => {
  it("reads the text blocks and skips thinking", () => {
    expect(answerText({ content: [{ type: "thinking" }, { type: "text", text: "{\"a\":" } as { type: string }, { type: "text", text: "1}" } as { type: string }] })).toBe("{\"a\":1}");
  });
});
