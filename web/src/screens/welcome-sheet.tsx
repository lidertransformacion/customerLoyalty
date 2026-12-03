import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { photoSpec } from "../core/photos";
import { useCopy } from "../i18n";
import { LivingPhoto } from "../motion/living-photo";
import { usePresence } from "../state/presence";
import { Press } from "../ui/press";
import { Icon, type IconName } from "./settings-parts";

/** Local memory of the welcome already said to this member on this phone. */
const SEEN_KEY = (memberId: string) => `brujula.welcome.${memberId}`;
/** A member who signed up on another phone still hears it, within their first two weeks. */
export const WELCOME_WINDOW_DAYS = 14;

export function welcomeSeen(memberId: string): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY(memberId)) === "1";
  } catch {
    return false;
  }
}

export function markWelcomeSeen(memberId: string): void {
  try {
    window.localStorage.setItem(SEEN_KEY(memberId), "1");
  } catch {
    // private mode: it may be said again, never an error
  }
}

export function isNewMember(createdAt: string, now: Date): boolean {
  const days = (now.getTime() - new Date(createdAt).getTime()) / 86_400_000;
  return days >= 0 && days <= WELCOME_WINDOW_DAYS;
}

type Props = {
  open: boolean;
  firstName: string;
  tasteOn: boolean;
  tasteAnswered: boolean;
  identityOn: boolean;
  verified: boolean;
  onClaim: () => void;
  onTaste: () => void;
  onIdentity: () => void;
  onClose: () => void;
};

/**
 * Said once to a new member: the first premium experience that comes with the account, and why
 * letting the house know them pays (their tastes, their identity). A flyer, not a form.
 */
export function WelcomeSheet({ open, firstName, tasteOn, tasteAnswered, identityOn, verified, onClaim, onTaste, onIdentity, onClose }: Props) {
  const copy = useCopy();
  const t = copy.welcomeSheet;
  const asks: { key: string; icon: IconName; title: string; hint: string; go: () => void }[] = [];
  if (tasteOn && !tasteAnswered) asks.push({ key: "taste", icon: "sparkle", title: t.taste, hint: t.tasteHint, go: onTaste });
  if (identityOn && !verified) asks.push({ key: "identity", icon: "shield", title: t.identity, hint: t.identityHint, go: onIdentity });

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="welcome"
          className="campaign-pop-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          data-testid="welcome-sheet"
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="welcome-title"
            className="campaign-pop"
            initial={{ opacity: 0, scale: 0.94, y: 24 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="campaign-pop-card welcome-card">
              <LivingPhoto photo={photoSpec("espresso.jpg")} radius={0} style={{ height: 190 }} interactive={false}>
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(20,24,40,0.05) 40%, rgba(20,24,40,0.55))" }} />
                <div className="welcome-badge">{t.kicker}</div>
              </LivingPhoto>
              <Press quiet className="campaign-pop-close" aria-label={copy.web.close} onClick={onClose} data-testid="welcome-close">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </Press>
              <div className="campaign-pop-body">
                <div id="welcome-title" className="serif campaign-pop-title">{t.title(firstName)}</div>
                <div className="campaign-pop-text">{t.body}</div>
                <Press className="ink-button" style={{ marginTop: 14 }} onClick={onClaim} data-testid="welcome-claim">{t.claim}</Press>
                {asks.length > 0 ? (
                  <>
                    <div className="welcome-know">{t.knowYou}</div>
                    <div className="welcome-asks">
                      {asks.map((ask) => (
                        <Press key={ask.key} quiet className="welcome-ask" onClick={ask.go} data-testid={`welcome-${ask.key}`}>
                          <span className="welcome-ask-icon"><Icon name={ask.icon} /></span>
                          <span className="grow" style={{ minWidth: 0 }}>
                            <span className="welcome-ask-title">{ask.title}</span>
                            <span className="welcome-ask-hint">{ask.hint}</span>
                          </span>
                          <span className="home-usual-go" aria-hidden="true">›</span>
                        </Press>
                      ))}
                    </div>
                  </>
                ) : null}
                <Press quiet className="welcome-later" onClick={onClose} data-testid="welcome-later">{t.later}</Press>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** Home's quiet ask, in the manner of «¿Lo de siempre?»: one line, an icon, an arrow. */
export function AskRow({ icon, title, body, onClick, testId }: { icon: IconName; title: string; body: string; onClick: () => void; testId: string }) {
  return (
    <Press quiet className="home-usual home-ask" onClick={onClick} data-testid={testId}>
      <span className="home-ask-icon" aria-hidden="true"><Icon name={icon} size={20} /></span>
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="home-usual-ask">{title}</span>
        <span className="home-usual-names">{body}</span>
      </span>
      <span className="home-usual-go" aria-hidden="true">›</span>
    </Press>
  );
}

const FLYER_KEY = "brujula.guest-flyer";

/**
 * A guest who only came to look at the menu: once per visit (session), a moment after the menu
 * opens, the flyer of the first premium experience and the way in. Never in the menu-only build.
 */
export function GuestFlyer({ enabled }: { enabled: boolean }) {
  const copy = useCopy();
  const t = copy.guestFlyer;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // after the opening question about location, never on top of it
  const locating = usePresence().promptDue;

  useEffect(() => {
    if (!enabled || locating) return;
    let shown = false;
    try {
      shown = window.sessionStorage.getItem(FLYER_KEY) === "1";
    } catch {
      shown = false;
    }
    if (shown) return;
    const timer = window.setTimeout(() => setOpen(true), 1800);
    return () => window.clearTimeout(timer);
  }, [enabled, locating]);

  const close = (then?: string) => {
    try {
      window.sessionStorage.setItem(FLYER_KEY, "1");
    } catch {
      // private mode: it may come back next time, never an error
    }
    setOpen(false);
    if (then) navigate(then);
  };

  return (
    <AnimatePresence>
      {open && enabled ? (
        <motion.div key="flyer" className="campaign-pop-backdrop" style={{ position: "fixed" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => close()} data-testid="guest-flyer">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="flyer-title"
            className="campaign-pop"
            initial={{ opacity: 0, scale: 0.94, y: 24 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="campaign-pop-card welcome-card">
              <LivingPhoto photo={photoSpec("filter.jpg")} radius={0} style={{ height: 210 }} interactive={false}>
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(20,24,40,0.05) 40%, rgba(20,24,40,0.55))" }} />
                <div className="welcome-badge">{t.kicker}</div>
              </LivingPhoto>
              <Press quiet className="campaign-pop-close" aria-label={copy.web.close} onClick={() => close()} data-testid="guest-flyer-close">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </Press>
              <div className="campaign-pop-body">
                <div id="flyer-title" className="serif campaign-pop-title">{t.title}</div>
                <div className="campaign-pop-text">{t.body}</div>
                <div className="campaign-pop-actions">
                  <Press className="ink-button" onClick={() => close("/signup")} data-testid="guest-flyer-create">{t.create}</Press>
                  <Press className="ghost-button" onClick={() => close()} data-testid="guest-flyer-later">{t.later}</Press>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
