import type { ReactNode } from "react";

import { haptics } from "../core/haptics";
import { Glass } from "./glass";
import { Press } from "./press";
import "../screens/benefits.css";

/** One option of a step («Consumir aquí», «Con tarjeta»…): an icon, a title, one line; the chosen one in the house's blue. */
export function Choice({ on, title, hint, icon, testId, onClick, disabled }: { on: boolean; title: string; hint: string; icon: ReactNode; testId: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <Press quiet className={on ? "os-choice on" : "os-choice"} onClick={() => { if (disabled) return; haptics.select(); onClick?.(); }} aria-pressed={on} aria-disabled={disabled} data-testid={testId} style={disabled ? { opacity: 0.55 } : undefined}>
      <Glass flat style={{ background: on ? "rgba(30,45,84,0.1)" : "var(--cream)", outline: on ? "1.5px solid var(--brujula-blue)" : "none" }}>
        <span className="os-choice-icon" aria-hidden="true">{icon}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span className="os-choice-title">{title}</span>
          <span className="os-choice-hint">{hint}</span>
        </span>
      </Glass>
    </Press>
  );
}

/** A cup with its saucer: «Consumir aquí». */
export const HereIcon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 8h12v5.5A5.5 5.5 0 0 1 11.5 19h-1A5.5 5.5 0 0 1 5 13.5Z" />
    <path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17" />
    <path d="M9 3.5c0 1.2-1 1.2-1 2.4M12.5 3.5c0 1.2-1 1.2-1 2.4" />
  </svg>
);

/** A paper bag: «Para llevar». */
export const ToGoIcon = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 8h12l-1.2 12.2a1 1 0 0 1-1 .8H8.2a1 1 0 0 1-1-.8z" />
    <path d="M5 8h14M9 8V6.5A3 3 0 0 1 15 6.5V8" />
  </svg>
);
