import { useCallback, useEffect, useRef, useState } from "react";

import type { ApiFailure, ApiResult } from "../../core/api";

export type Load<T> =
  | { status: "loading"; data: T | null; error: null }
  | { status: "ready"; data: T; error: null }
  | { status: "error"; data: T | null; error: ApiFailure };

/**
 * Loads one answer and loads it again when `key` changes. The previous answer stays on screen
 * while the next one comes (dimmed), and a request overtaken by a newer one is cancelled.
 * A null `run` loads nothing (and keeps nothing) until it is given.
 */
export function useLoad<T>(run: ((signal: AbortSignal) => Promise<ApiResult<T>>) | null, key: string): Load<T> & { retry: () => void } {
  const [state, setState] = useState<Load<T>>({ status: "loading", data: null, error: null });
  const [attempt, setAttempt] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    const current = runRef.current;
    if (!current) {
      setState({ status: "loading", data: null, error: null });
      return;
    }
    const controller = new AbortController();
    setState((s) => ({ status: "loading", data: s.data, error: null }));
    void current(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setState({ status: "ready", data: result.data, error: null });
      else if (result.error.code !== "aborted") setState((s) => ({ status: "error", data: s.data, error: result.error }));
    });
    return () => controller.abort();
  }, [key, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
