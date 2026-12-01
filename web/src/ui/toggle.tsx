import { motion } from "motion/react";
import type { ReactNode } from "react";

import { Press } from "./press";

type Props = {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testId: string;
  /** The change is on its way to the house: the switch waits. */
  busy?: boolean;
  /** A small line icon before the sentence (Settings rows). */
  icon?: ReactNode;
};

/** A permission you can turn on and off: the sentence, when it was last changed, and a switch that slides. */
export function Toggle({ label, hint, checked, onChange, testId, busy, icon }: Props) {
  return (
    <Press
      type="button"
      quiet
      role="switch"
      aria-checked={checked}
      aria-busy={busy ? true : undefined}
      disabled={busy}
      onClick={() => onChange(!checked)}
      data-testid={testId}
      style={{ display: "flex", gap: 14, alignItems: "center", textAlign: "left", width: "100%", padding: "12px 0", opacity: busy ? 0.6 : 1 }}
    >
      {icon}
      <span className="grow" style={{ fontSize: 15, lineHeight: 1.4 }}>
        {label}
        {hint ? <span style={{ display: "block", fontSize: 12, color: "var(--smoke)", marginTop: 2 }}>{hint}</span> : null}
      </span>
      <motion.span
        aria-hidden="true"
        style={{ width: 48, height: 28, borderRadius: 14, padding: 3, flexShrink: 0, display: "flex", boxShadow: "inset 0 1px 2px rgba(27,22,18,0.18)" }}
        initial={false}
        animate={{ background: checked ? "#1b1612" : "rgba(27,22,18,0.14)" }}
      >
        <motion.span
          style={{ width: 22, height: 22, borderRadius: 11, background: "#fff", boxShadow: "0 2px 6px -1px rgba(27,22,18,0.4)" }}
          initial={false}
          animate={{ x: checked ? 20 : 0 }}
          transition={{ type: "spring", stiffness: 500, damping: 32 }}
        />
      </motion.span>
    </Press>
  );
}
