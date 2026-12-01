import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage, MessageCreateParamsNonStreaming as BetaCreateParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { BatchCreateParams, MessageBatch, MessageBatchIndividualResponse } from "@anthropic-ai/sdk/resources/messages/batches";
import type { Message } from "@anthropic-ai/sdk/resources/messages/messages";

/**
 * The one door to the Anthropic API (Claude). Server side only: the key comes from the
 * environment (`ANTHROPIC_API_KEY`, Secrets Manager on AWS), never from a file in the repository,
 * never to the browser, never into a log line.
 *
 * - `ClaudePort` is what the AI layer uses of the SDK: a direct message (beta path, so the
 *   server-side refusal fallback can ride along) and the Message Batches API. Tests inject a fake.
 * - `withRetry` retries what is worth retrying (429, 5xx, a dropped connection) with exponential
 *   backoff, and nothing else. The SDK's own retries are off (`maxRetries: 0`) so there is one
 *   policy, in one place, that a test can drive.
 * - `estimateCostUsd` turns a response's `usage` into dollars with the published prices.
 */

/** The model of every call. Claude Opus 5.5: thinking is always on; effort is set on each call. */
export const AI_MODEL = "claude-opus-5-5";

/**
 * Server-side refusal fallback (beta): on a policy decline the API re-runs the same request on the
 * model Anthropic recommends for that category, inside the same call. Not available on the
 * Batches API, which therefore runs without it (a declined item is simply left to the rules).
 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type ClaudePort = {
  createMessage: (params: BetaCreateParams) => Promise<BetaMessage>;
  createBatch: (params: BatchCreateParams) => Promise<MessageBatch>;
  retrieveBatch: (id: string) => Promise<MessageBatch>;
  batchResults: (id: string) => AsyncIterable<MessageBatchIndividualResponse>;
};

export type { BetaCreateParams, BetaMessage, BatchCreateParams, Message, MessageBatch, MessageBatchIndividualResponse };

/** The real client. Built once per process, only when a key is configured. */
export function createClaude(apiKey: string): ClaudePort {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 120_000 });
  return {
    createMessage: (params) => client.beta.messages.create(params),
    createBatch: (params) => client.messages.batches.create(params),
    retrieveBatch: (id) => client.messages.batches.retrieve(id),
    batchResults: (id) => ({
      async *[Symbol.asyncIterator]() {
        for await (const result of await client.messages.batches.results(id)) yield result;
      },
    }),
  };
}

/* ---------- errors and retries ---------- */

/** What went wrong, as a reason code that may be stored and logged (never the message text). */
export type ClaudeFailure = "rate_limited" | "overloaded" | "server_error" | "connection" | "timeout" | "bad_request" | "auth" | "permission" | "not_found" | "unknown";

export function failureOf(error: unknown): ClaudeFailure {
  // most specific first: a timeout is a connection error, a 529 is an internal server error
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (error instanceof Anthropic.APIConnectionError) return "connection";
  if (error instanceof Anthropic.RateLimitError) return "rate_limited";
  if (error instanceof Anthropic.AuthenticationError) return "auth";
  if (error instanceof Anthropic.PermissionDeniedError) return "permission";
  if (error instanceof Anthropic.NotFoundError) return "not_found";
  if (error instanceof Anthropic.BadRequestError) return "bad_request";
  if (error instanceof Anthropic.InternalServerError) return error.status === 529 ? "overloaded" : "server_error";
  if (error instanceof Anthropic.APIError) return typeof error.status === "number" && error.status >= 500 ? "server_error" : "unknown";
  return "unknown";
}

/** 429, 5xx and network trouble are worth another try; a 4xx is not. */
export function isRetryable(failure: ClaudeFailure): boolean {
  return failure === "rate_limited" || failure === "overloaded" || failure === "server_error" || failure === "connection" || failure === "timeout";
}

export class ClaudeCallError extends Error {
  readonly failure: ClaudeFailure;
  readonly attempts: number;
  constructor(failure: ClaudeFailure, attempts: number, cause: unknown) {
    super(`Claude call failed: ${failure} after ${attempts} attempt(s)`);
    this.name = "ClaudeCallError";
    this.failure = failure;
    this.attempts = attempts;
    this.cause = cause;
  }
}

export type RetryOptions = {
  attempts?: number;
  baseDelayMs?: number;
  /** Injected so tests do not wait. */
  sleep?: (ms: number) => Promise<void>;
};

export const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `call`, retrying a retryable failure with exponential backoff (1 s, 2 s, 4 s… plus jitter). Throws `ClaudeCallError`. */
export async function withRetry<T>(call: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 3;
  const base = options.baseDelayMs ?? 1000;
  const sleep = options.sleep ?? realSleep;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      const failure = failureOf(error);
      if (!isRetryable(failure) || attempt >= attempts) throw new ClaudeCallError(failure, attempt, error);
      const retryAfter = retryAfterMs(error);
      await sleep(retryAfter ?? base * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
    }
  }
}

/** The `retry-after` header of a 429 or 529, in milliseconds, capped at a minute. */
function retryAfterMs(error: unknown): number | null {
  if (!(error instanceof Anthropic.APIError) || !error.headers) return null;
  const value = error.headers.get("retry-after");
  const seconds = value === null ? NaN : Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(60_000, seconds * 1000) : null;
}

/* ---------- reading a response ---------- */

/** The text the model answered (structured outputs put the JSON in the text blocks). Thinking blocks are skipped. */
export function answerText(message: { content: ReadonlyArray<{ type: string }> }): string {
  let text = "";
  for (const block of message.content) {
    if (block.type === "text") text += (block as unknown as { text: string }).text;
  }
  return text;
}

export type TokenCounts = { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number };

export function tokensOf(usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null } | null | undefined): TokenCounts {
  return {
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    cacheWriteTokens: usage?.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage?.cache_read_input_tokens ?? 0,
  };
}

/* ---------- cost ---------- */

/** Dollars per million tokens (Claude API list prices). A model not listed is priced as the dearest known, so an estimate never undershoots. */
const PRICES: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
};
const DEAREST = { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 };

/** The estimated cost of one response. The Batches API bills half. Thinking tokens are output tokens. */
export function estimateCostUsd(model: string, tokens: TokenCounts, options: { batch?: boolean } = {}): number {
  const price = Object.entries(PRICES).find(([name]) => model === name || model.startsWith(`${name}-2`))?.[1] ?? DEAREST;
  const dollars =
    (tokens.inputTokens * price.input + tokens.outputTokens * price.output + tokens.cacheWriteTokens * price.cacheWrite + tokens.cacheReadTokens * price.cacheRead) / 1_000_000;
  const total = options.batch ? dollars / 2 : dollars;
  return Math.round(total * 1_000_000) / 1_000_000;
}
