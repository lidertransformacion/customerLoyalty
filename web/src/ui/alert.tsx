import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { useReduced } from "../motion/prefs";

export type AlertOptions = {
  title: string;
  message?: string;
  /** The button that says yes. */
  confirm: string;
  /** Omit for an alert with a single button. */
  cancel?: string;
  /** Sign out, delete, turn off: the yes button in roast, like a native destructive action. */
  destructive?: boolean;
  testId?: string;
};

type Pending = AlertOptions & { resolve: (yes: boolean) => void };

const AlertContext = createContext<((options: AlertOptions) => Promise<boolean>) | null>(null);

/**
 * `const ask = useAlert(); if (await ask({...})) …`: a centred dialog in the manner of the phone's
 * own alerts, for the moments that deserve a second «¿seguro?». One at a time.
 */
export function useAlert(): (options: AlertOptions) => Promise<boolean> {
  const ask = useContext(AlertContext);
  if (!ask) throw new Error("useAlert needs <AlertProvider>");
  return ask;
}

export function AlertProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const queue = useRef<Pending[]>([]);

  const ask = useCallback(
    (options: AlertOptions) =>
      new Promise<boolean>((resolve) => {
        const item = { ...options, resolve };
        setPending((current) => {
          if (current) {
            queue.current.push(item);
            return current;
          }
          return item;
        });
        haptics.tap();
      }),
    [],
  );

  const answer = useCallback((yes: boolean) => {
    setPending((current) => {
      current?.resolve(yes);
      return queue.current.shift() ?? null;
    });
  }, []);

  return (
    <AlertContext.Provider value={ask}>
      {children}
      <AlertDialog pending={pending} onAnswer={answer} />
    </AlertContext.Provider>
  );
}

function AlertDialog({ pending, onAnswer }: { pending: Pending | null; onAnswer: (yes: boolean) => void }) {
  const reduced = useReduced();
  const closeLabel = useCopy().web.close;
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!pending) return;
    confirmRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onAnswer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, onAnswer]);

  return (
    <AnimatePresence>
      {pending ? (
        <motion.div
          key="alert"
          className="alert-layer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
        >
          <button className="alert-backdrop" aria-label={closeLabel} onClick={() => onAnswer(false)} data-testid="alert-backdrop" />
          <motion.div
            className="alert-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="alert-title"
            data-testid={pending.testId ?? "alert"}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 1.08 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 520, damping: 34, mass: 0.7 }}
          >
            <div className="alert-text">
              <div id="alert-title" className="alert-title">{pending.title}</div>
              {pending.message ? <div className="alert-message">{pending.message}</div> : null}
            </div>
            <div className={pending.cancel ? "alert-actions two" : "alert-actions"}>
              {pending.cancel ? (
                <button className="alert-button" onClick={() => onAnswer(false)} data-testid="alert-cancel">
                  {pending.cancel}
                </button>
              ) : null}
              <button
                ref={confirmRef}
                className={pending.destructive ? "alert-button strong destructive" : "alert-button strong"}
                onClick={() => onAnswer(true)}
                data-testid="alert-confirm"
              >
                {pending.confirm}
              </button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
