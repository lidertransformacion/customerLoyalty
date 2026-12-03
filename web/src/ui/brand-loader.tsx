import { motion } from "motion/react";

import { BRAND } from "../core/photos";
import { useCopy } from "../i18n";
import { useReduced } from "../motion/prefs";

type Props = {
  /** Under the logo, e.g. «Abriendo tu Brújula». */
  label?: string;
  testId?: string;
};

/**
 * What a member sees while the house answers: the logo breathing and a thin line moving under it,
 * never a white page. Full screen, on top of whatever is behind (`position: absolute`).
 */
export function BrandLoader({ label, testId = "brand-loader" }: Props) {
  const copy = useCopy();
  const reduced = useReduced();
  return (
    <motion.div
      className="brand-loader"
      data-testid={testId}
      role="status"
      aria-live="polite"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
      transition={{ duration: 0.2, delay: 0.08 }}
    >
      <motion.img
        src={BRAND.wordmark}
        alt={copy.brand}
        className="brand-loader-logo"
        animate={reduced ? undefined : { opacity: [0.55, 1, 0.55], scale: [0.985, 1, 0.985] }}
        transition={reduced ? undefined : { duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
      />
      <div className="brand-loader-track" aria-hidden>
        <span className="brand-loader-bar" />
      </div>
      {label ? <div className="brand-loader-label">{label}</div> : null}
    </motion.div>
  );
}
