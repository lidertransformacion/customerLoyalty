import { motion } from "motion/react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { useReduced } from "../motion/prefs";

type Props = {
  children: ReactNode;
  dark?: boolean;
  style?: CSSProperties;
  direction?: "fade" | "up" | "right";
  testId?: string;
  className?: string;
};

/** The very first screen of the visit is already there when the page opens: it does not slide in. */
let booted = false;

/** A full screen that arrives and leaves the way native screens do. */
export function Screen({ children, dark, style, direction = "fade", testId, className }: Props) {
  const reduced = useReduced();
  const [first] = useState(() => {
    const value = !booted;
    booted = true;
    return value;
  });
  const enter =
    direction === "up"
      ? { opacity: 0, y: 28 }
      : direction === "right"
        ? { opacity: 0, x: 40 }
        : { opacity: 0, scale: 0.985 };
  return (
    <motion.div
      className={className ? `screen ${className}` : "screen"}
      data-testid={testId}
      style={{ background: dark ? "var(--ink)" : "var(--white)", ...style }}
      initial={first ? false : reduced ? { opacity: 0 } : enter}
      animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
      exit={reduced ? { opacity: 0, transition: { duration: 0.12 } } : { opacity: 0, scale: 0.99, transition: { duration: 0.14, ease: "easeOut" } }}
      // the movement on the compositor (transform, opacity) and short: a slow phone must not look stuck
      transition={{
        opacity: { duration: 0.18, ease: "easeOut" },
        default: { type: "spring", stiffness: 420, damping: 38, mass: 0.7 },
      }}
    >
      {children}
    </motion.div>
  );
}
