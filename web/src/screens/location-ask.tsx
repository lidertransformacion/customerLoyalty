import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { BRAND } from "../core/photos";
import { useCopy } from "../i18n";
import { usePresence } from "../state/presence";
import { useAlert } from "../ui/alert";
import { Press } from "../ui/press";
import "./home.css";

/**
 * On opening the app, guest or member: why the house would like to know where they are, and the
 * button that brings the phone's own question (the browser's, which on a phone is the system's).
 * Once per visit until it is decided; once decided, the browser keeps the answer. If the answer
 * was no, how to turn it on again, said once.
 */
export function LocationAsk() {
  const copy = useCopy();
  const t = copy.locationAsk;
  const presence = usePresence();
  const ask = useAlert();
  const [ready, setReady] = useState(false);
  const asked = useRef(false);

  useEffect(() => {
    if (!presence.promptDue) return;
    const timer = window.setTimeout(() => setReady(true), 700);
    return () => window.clearTimeout(timer);
  }, [presence.promptDue]);

  // asked here and the phone said no: how to turn it on, once
  useEffect(() => {
    if (!asked.current || presence.permission !== "denied") return;
    asked.current = false;
    void ask({ title: t.deniedTitle, message: t.deniedBody, confirm: t.deniedOk, testId: "location-denied" });
  }, [presence.permission, ask, t]);

  const allow = () => {
    asked.current = true;
    presence.skipPrompt();
    presence.ask();
  };

  return (
    <AnimatePresence>
      {presence.promptDue && ready ? (
        <motion.div key="location" className="campaign-pop-backdrop" style={{ position: "fixed" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} data-testid="location-ask">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="location-title"
            className="campaign-pop"
            initial={{ opacity: 0, scale: 0.94, y: 24 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
          >
            <div className="campaign-pop-card welcome-card location-card">
              <div className="location-hero" aria-hidden="true">
                <img src={BRAND.wordmark} alt="" className="location-logo" />
                <span className="location-pin">
                  <motion.span className="location-ring" animate={{ scale: [1, 1.9], opacity: [0.45, 0] }} transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }} />
                  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" />
                    <circle cx="12" cy="10" r="2.4" />
                  </svg>
                </span>
              </div>
              <div className="campaign-pop-body">
                <div className="kicker" style={{ color: "var(--roast)" }}>{t.kicker}</div>
                <div id="location-title" className="serif campaign-pop-title">{t.title}</div>
                <div className="campaign-pop-text">{t.body}</div>
                <div className="campaign-pop-actions">
                  <Press className="ink-button" onClick={allow} data-testid="location-allow">{t.allow}</Press>
                  <Press className="ghost-button" onClick={presence.skipPrompt} data-testid="location-later">{t.later}</Press>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
