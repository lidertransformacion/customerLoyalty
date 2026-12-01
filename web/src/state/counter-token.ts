import { useCallback, useEffect, useRef, useState } from "react";

import { renewDelay, slotFrom, tokenView, untilDead, type TokenSlot, type TokenView } from "../core/counter-token";
import { useAccount } from "./account-context";
import { api } from "./config";

/**
 * The code the counter scans, kept fresh while it is on screen.
 *
 * Asks `GET /me/counter-token` when the sheet opens and again every minute (the server says how
 * often), so the code shown always has time left of its two minutes. It asks again when the page
 * comes back to the front and stops while it is hidden or the sheet is closed. Without network
 * the last code stays while it is still good; after that the view says "offline" and the sheet
 * tells the member to give their cedula instead. The token is never stored outside this memory.
 *
 * When a cashier spends cerezas at the till from the code (`codeSpent` grows), that code has done
 * its work: it is dropped at once, never shown again, and a new one is asked for straight away if
 * the sheet is open, so a second reward or the purchase does not wait for the minute.
 */
export function useCounterToken(open: boolean): { view: TokenView; retry: () => void } {
  const [slot, setSlot] = useState<TokenSlot | null>(null);
  const [failures, setFailures] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [kick, setKick] = useState(0);
  const slotRef = useRef<TokenSlot | null>(null);
  const { codeSpent } = useAccount();
  const spentRef = useRef(codeSpent);

  useEffect(() => {
    if (spentRef.current !== codeSpent) {
      spentRef.current = codeSpent;
      slotRef.current = null;
      setSlot(null);
    }
    if (!open) return;
    let stopped = false;
    let asking = false;
    let timer: number | null = null;
    let current = slotRef.current;
    let failed = 0;
    // a new code every time the sheet opens; the one from before stays on screen while it is still good
    let askAt = 0;
    setFailures(0);

    const schedule = () => {
      if (stopped) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      if (document.visibilityState !== "visible") return;
      const at = Date.now();
      const dead = untilDead(current, at);
      let wait = Math.max(0, askAt - at);
      if (dead !== null && dead > 0) wait = Math.min(wait, dead);
      timer = window.setTimeout(() => void step(), Math.max(250, wait));
    };

    const step = async () => {
      if (stopped) return;
      const at = Date.now();
      setNow(at);
      if (at >= askAt && !asking) {
        asking = true;
        const result = await api.call("me.counterToken");
        asking = false;
        if (stopped) return;
        const after = Date.now();
        const next = result.ok ? slotFrom(result.data, after) : null;
        if (next) {
          current = next;
          slotRef.current = next;
          failed = 0;
          askAt = next.renewAtMs;
          setSlot(next);
        } else {
          // the session ended: the app is already on its way to "sign in"
          if (!result.ok && result.error.code === "unauthenticated") {
            stopped = true;
            return;
          }
          failed += 1;
          askAt = after + renewDelay(current, after, failed);
        }
        setFailures(failed);
        setNow(after);
      }
      schedule();
    };

    const wake = () => {
      if (document.visibilityState !== "visible") {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        return;
      }
      askAt = 0;
      void step();
    };

    void step();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, [open, kick, codeSpent]);

  const retry = useCallback(() => setKick((n) => n + 1), []);

  return { view: open ? tokenView(slot, now, failures) : { kind: "loading" }, retry };
}
