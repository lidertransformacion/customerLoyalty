import { useCallback, useEffect, useState } from "react";

import type { CreateFeedbackRequest, FeedbackDue } from "@/src/contract/api";

import type { ApiResult } from "../core/api";
import { emptyFeedbackMemory, feedbackMemoryFrom, feedbackShown, type FeedbackMemory } from "../core/feedback-prompt";
import { readJson, writeJson } from "../core/storage";
import { api } from "./config";

/**
 * «¿Cómo estuvo?» on Home (schema 6): what the server says may be rated (`GET /me/feedback/due`),
 * how often this phone asked (`core/feedback-prompt.ts` decides), and the answer
 * (`POST /me/feedback`). The memory lives in localStorage per member; nothing of it is sent.
 */

const KEY = "libertario-feedback-prompt-v1";

function read(memberId: string): FeedbackMemory {
  return feedbackMemoryFrom(readJson(KEY, (value): value is unknown => typeof value === "object" && value !== null), memberId);
}

export function useFeedback(memberId: string | null, active: boolean) {
  const [due, setDue] = useState<FeedbackDue | null>(null);
  const [memory, setMemory] = useState<FeedbackMemory | null>(() => (memberId ? read(memberId) : null));

  useEffect(() => {
    setMemory(memberId ? read(memberId) : null);
  }, [memberId]);

  const refresh = useCallback(async () => {
    if (!active) {
      setDue(null);
      return;
    }
    const result = await api.call("feedback.due");
    if (result.ok) setDue(result.data.due);
  }, [active]);

  useEffect(() => {
    void refresh();
    if (!active) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [active, refresh]);

  const markShown = useCallback(
    (subjectId: string) => {
      if (!memberId) return;
      setMemory((current) => {
        const next = feedbackShown(current ?? emptyFeedbackMemory(memberId), subjectId, Date.now());
        writeJson(KEY, next);
        return next;
      });
    },
    [memberId],
  );

  const send = useCallback(async (body: CreateFeedbackRequest): Promise<ApiResult<unknown>> => {
    const result = await api.call("feedback.create", { body });
    // answered, skipped or already answered elsewhere: nothing more to ask about this visit
    if (result.ok || result.error.code === "conflict" || result.error.code === "not_found") setDue(null);
    return result;
  }, []);

  return { due, memory, refresh, markShown, send };
}
