import type { ApiResult } from "../../../core/api";

import { isConnectionFailure } from "./refusal";

/**
 * Retrying a call that got no answer. Pure: the wait is injected.
 *
 * - Search and resolve change nothing on the server: one quiet retry, then "Sin conexión".
 * - A redemption retries with the same `Idempotency-Key` at 2, 4 and 8 seconds; the server's
 *   replay check returns the first answer, even after the presence has run out.
 */
export const READ_RETRY_DELAYS_MS: readonly number[] = [700];
export const REDEEM_RETRY_DELAYS_MS: readonly number[] = [2000, 4000, 8000];

export type Wait = (ms: number) => Promise<void>;

export async function withRetries<T>(
  call: () => Promise<ApiResult<T>>,
  delays: readonly number[],
  wait: Wait,
  onRetry?: (attempt: number) => void,
): Promise<ApiResult<T>> {
  let result = await call();
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (result.ok || !isConnectionFailure(result.error)) return result;
    onRetry?.(attempt + 1);
    await wait(delays[attempt] ?? 0);
    result = await call();
  }
  return result;
}
