import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type React from "react";

type Props = {
  /** Stamps earned toward the door shown. */
  stamps: number;
  /** Seals in the row: the stamps the next level asks for (6 for Travesía, 12 for Origen). */
  total: number;
  /** Diameter of one seal, in px. */
  size?: number;
  /** Read aloud instead of the row: «3 de 10 sellos». */
  label: string;
  testId?: string;
  /** The row fills its width: each seal takes an equal share (the card's front). `size` is then ignored. */
  fluid?: boolean;
  /** Grows when a collection is completed: every seal bounces once, one after another. */
  wave?: number;
};

/**
 * The logbook row as the round seal of Libertario: the ring, the scalloped rosette and the compass
 * arrow of the logo. An earned stamp fills in the blue of the house; one still to come is the seal
 * faded, in the colour of the coffee. When a purchase leaves a new stamp, its seal is pressed in.
 */
export function Stamps({ stamps, total, size = 26, label, testId = "stamps", fluid = false, wave = 0 }: Props) {
  const filled = Math.max(0, Math.min(stamps, total));
  // the seals pressed since the row was last drawn: only those animate, never the ones already there
  const before = useRef(filled);
  const [fresh, setFresh] = useState<{ from: number; to: number; id: number } | null>(null);
  useEffect(() => {
    if (filled > before.current) setFresh({ from: before.current, to: filled, id: Date.now() });
    before.current = filled;
  }, [filled]);
  return (
    <div
      role="img"
      aria-label={label}
      style={fluid ? { display: "grid", gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))`, gap: "clamp(2px, 0.9%, 6px)", alignItems: "center", width: "100%" } : { display: "flex", gap: Math.round(size * 0.22), alignItems: "center" }}
      data-testid={testId}
      data-filled={filled}
      data-total={total}
    >
      {Array.from({ length: total }, (_, index) => {
        const pressed = !!fresh && index >= fresh.from && index < fresh.to;
        return (
          <motion.span
            key={`${index}-${wave}`}
            initial={wave > 0 ? { scale: 1, y: 0 } : false}
            animate={wave > 0 ? { scale: [1, 1.28, 1], y: [0, -4, 0] } : { scale: 1 }}
            transition={{ duration: 0.55, delay: 0.25 + index * 0.06, ease: "easeOut" }}
            style={{ display: "block", lineHeight: 0 }}
          >
            <Seal earned={index < filled} size={fluid ? null : size} pressed={pressed ? fresh!.id + index : null} delay={pressed ? (index - fresh!.from) * 0.12 : 0} />
          </motion.span>
        );
      })}
    </div>
  );
}

/** The official Libertario seal (logosímbolo, from the brand files), as a mask any colour can fill. */
export const SEAL_MASK = "/brand/sello-oficial.png";

const markStyle = (inset: string, background: string): React.CSSProperties => ({
  position: "absolute",
  inset,
  background,
  WebkitMaskImage: `url(${SEAL_MASK})`,
  maskImage: `url(${SEAL_MASK})`,
  WebkitMaskSize: "contain",
  maskSize: "contain",
  WebkitMaskRepeat: "no-repeat",
  maskRepeat: "no-repeat",
  WebkitMaskPosition: "center",
  maskPosition: "center",
});

const disc: React.CSSProperties = { position: "absolute", inset: 0, borderRadius: "50%" };

function Seal({ earned, size, pressed, delay }: { earned: boolean; /** Null: as wide as its cell. */ size: number | null; pressed: number | null; delay: number }) {
  return (
    <span style={size === null ? { position: "relative", width: "100%", aspectRatio: "1", display: "block" } : { position: "relative", width: size, height: size, flexShrink: 0, display: "inline-block" }} data-earned={earned ? "1" : "0"} className="seal">
      <motion.span
        aria-hidden="true"
        key={pressed ?? "still"}
        initial={pressed ? { scale: 0.35, rotate: -40, opacity: 0 } : false}
        animate={{ scale: 1, rotate: 0, opacity: 1 }}
        transition={{ type: "spring", stiffness: 320, damping: 15, delay }}
        style={{ position: "absolute", inset: 0, display: "block" }}
      >
        {earned ? (
          <>
            <span style={{ ...disc, background: "radial-gradient(circle at 35% 28%, var(--brujula-blue-lit), var(--brujula-blue) 62%)", boxShadow: "0 0 0 1px var(--seal-edge, var(--brujula-blue-edge))" }} />
            <span style={markStyle("8%", "#fff")} />
          </>
        ) : (
          <>
            <span style={{ ...disc, background: "var(--seal-faded-fill)" }} />
            <span style={markStyle("1%", "var(--seal-faded)")} />
          </>
        )}
      </motion.span>
      {/* the ink spreading when a new stamp is pressed in */}
      <AnimatePresence>
        {pressed ? (
          <motion.span
            key={pressed}
            aria-hidden="true"
            initial={{ scale: 0.6, opacity: 0.9 }}
            animate={{ scale: 2.1, opacity: 0 }}
            transition={{ duration: 0.9, ease: "easeOut", delay: delay + 0.15 }}
            style={{ position: "absolute", inset: 0, borderRadius: "50%", border: "2px solid var(--seal-edge, var(--brujula-blue-edge))", pointerEvents: "none" }}
          />
        ) : null}
      </AnimatePresence>
    </span>
  );
}
