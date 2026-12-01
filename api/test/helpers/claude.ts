import Anthropic from "@anthropic-ai/sdk";

import type { BatchCreateParams, BetaCreateParams, BetaMessage, ClaudePort, Message, MessageBatch, MessageBatchIndividualResponse } from "../../src/ai/claude";

/**
 * A fake Anthropic client for the AI layer's tests: no network, ever. It records every request
 * it was sent and answers with what the test queued (a message, an error to throw), or with the
 * default answer.
 */

export type FakeAnswer = BetaMessage | Error | ((params: BetaCreateParams) => BetaMessage | Error);

export type FakeClaude = ClaudePort & {
  /** Every direct request, in order. */
  calls: BetaCreateParams[];
  /** Every batch submitted. */
  batches: BatchCreateParams[];
  /** Queued answers for the next direct calls; when empty, `fallback` answers. */
  queue: FakeAnswer[];
  fallback: FakeAnswer;
  /** What `retrieveBatch` and `batchResults` answer, by batch id. */
  batchStatus: Map<string, MessageBatch["processing_status"]>;
  batchResultsOf: Map<string, MessageBatchIndividualResponse[]>;
};

export function usage(over: Partial<BetaMessage["usage"]> = {}): BetaMessage["usage"] {
  return {
    input_tokens: 120,
    output_tokens: 300,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 2000,
    ...over,
  } as BetaMessage["usage"];
}

/** A finished message whose text is `text` (structured outputs answer JSON in a text block). */
export function message(text: string, over: Partial<BetaMessage> = {}): BetaMessage {
  return {
    id: `msg_${Math.random().toString(36).slice(2, 10)}`,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text, citations: null },
    ],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: usage(),
    ...over,
  } as unknown as BetaMessage;
}

export function jsonMessage(value: unknown, over: Partial<BetaMessage> = {}): BetaMessage {
  return message(JSON.stringify(value), over);
}

/** A refusal: HTTP 200, `stop_reason: "refusal"`, no usable content. */
export function refusal(): BetaMessage {
  return { ...message(""), content: [], stop_reason: "refusal" } as unknown as BetaMessage;
}

export function rateLimited(): Error {
  return new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, "rate limited", new Headers());
}

export function overloaded(): Error {
  return new Anthropic.InternalServerError(529, { type: "error", error: { type: "overloaded_error", message: "overloaded" } }, "overloaded", new Headers());
}

export function badRequest(): Error {
  return new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "bad" } }, "bad request", new Headers());
}

/** A batch result for one member. */
export function batchSucceeded(customId: string, value: unknown, over: Partial<Message> = {}): MessageBatchIndividualResponse {
  return { custom_id: customId, result: { type: "succeeded", message: jsonMessage(value, over as Partial<BetaMessage>) as unknown as Message } };
}

export function fakeClaude(fallback: FakeAnswer = new Error("no answer queued")): FakeClaude {
  const fake: FakeClaude = {
    calls: [],
    batches: [],
    queue: [],
    fallback,
    batchStatus: new Map(),
    batchResultsOf: new Map(),
    createMessage: async (params) => {
      fake.calls.push(params);
      const next = fake.queue.length ? fake.queue.shift()! : fake.fallback;
      const answer = typeof next === "function" ? next(params) : next;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    createBatch: async (params) => {
      fake.batches.push(params);
      const id = `msgbatch_test_${fake.batches.length}_${Math.random().toString(36).slice(2, 8)}`;
      fake.batchStatus.set(id, "in_progress");
      return { id, type: "message_batch", processing_status: "in_progress" } as unknown as MessageBatch;
    },
    retrieveBatch: async (id) => ({ id, type: "message_batch", processing_status: fake.batchStatus.get(id) ?? "in_progress" }) as unknown as MessageBatch,
    batchResults: (id) => ({
      async *[Symbol.asyncIterator]() {
        for (const result of fake.batchResultsOf.get(id) ?? []) yield result;
      },
    }),
  };
  return fake;
}
