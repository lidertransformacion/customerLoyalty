import { useCallback, useEffect, useState } from "react";

import { readJson, writeJson } from "../core/storage";
import { emptyMemory, memoryFrom, sessionStarted, type PromptMemory } from "../core/taste-prompt";

/**
 * How often this phone offered «Déjanos conocerte» to this member (`core/taste-prompt.ts` decides
 * from it). Kept in localStorage per member, wrapped in try/catch (`readJson`/`writeJson`): a
 * private window just starts over, and nothing here is sent to the house.
 */

const KEY = "libertario-taste-prompt-v1";

/** Members whose session this page already counted. */
const counted = new Set<string>();

function read(memberId: string): PromptMemory {
  return memoryFrom(readJson(KEY, (value): value is unknown => typeof value === "object" && value !== null), memberId);
}

export function useTastePrompt(memberId: string | null): { memory: PromptMemory | null; update: (change: (memory: PromptMemory) => PromptMemory) => void } {
  const [memory, setMemory] = useState<PromptMemory | null>(() => (memberId ? read(memberId) : null));

  useEffect(() => {
    if (!memberId) {
      setMemory(null);
      return;
    }
    let next = read(memberId);
    if (!counted.has(memberId)) {
      counted.add(memberId);
      next = sessionStarted(next);
      writeJson(KEY, next);
    }
    setMemory(next);
  }, [memberId]);

  const update = useCallback(
    (change: (memory: PromptMemory) => PromptMemory) => {
      if (!memberId) return;
      setMemory((current) => {
        const next = change(current ?? emptyMemory(memberId));
        if (next !== current) writeJson(KEY, next);
        return next;
      });
    },
    [memberId],
  );

  return { memory, update };
}
