/**
 * Whether to hold back motion. The house wants its coffee to move, so the
 * operating system's "reduce motion" switch does not turn the experience off;
 * it only tones down the gyroscope tilt. Flip `MOTION_ALWAYS` to false to
 * honor the system setting everywhere again.
 */
import { useReducedMotion } from "motion/react";

export const MOTION_ALWAYS = true;

/**
 * Android draws a blurred backdrop and an SVG filter many times slower than iOS. Measured in the
 * app's WebView: scrolling the home kept the GPU busy 95 % of the time, half of it in blurs and
 * filters. So on Android the glass keeps its tint and rim without the blur (only the tab bar keeps
 * it), the photographs keep their drift but not their effects, and the lens stays off: `html.lite`
 * in the stylesheets (`styles/lite.css`), `LITE` in the components.
 */
export const LITE: boolean = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

export function useReduced(): boolean {
  const system = useReducedMotion();
  return MOTION_ALWAYS ? false : Boolean(system);
}

export function useTiltAllowed(): boolean {
  const system = useReducedMotion();
  return !system;
}
