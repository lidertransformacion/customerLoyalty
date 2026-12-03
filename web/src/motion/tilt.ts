import { useMotionValue, useSpring, type MotionValue } from "motion/react";
import { useEffect, useRef, type RefObject } from "react";

import { useTiltAllowed } from "./prefs";

type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<"granted" | "denied"> };

let tiltAsked = false;

/** iOS 13+ only shares the gyroscope after a tap asks for it. Safe to call anywhere; asks once. */
export function requestTiltPermission(): void {
  if (tiltAsked) return;
  const ctor = (typeof DeviceOrientationEvent !== "undefined" ? DeviceOrientationEvent : null) as OrientationCtor | null;
  if (!ctor || typeof ctor.requestPermission !== "function") {
    tiltAsked = true;
    return;
  }
  tiltAsked = true;
  ctor.requestPermission().catch(() => undefined);
}

if (typeof window !== "undefined") {
  const once = () => {
    requestTiltPermission();
    window.removeEventListener("pointerdown", once);
  };
  window.addEventListener("pointerdown", once, { passive: true });
}

export type Tilt<T extends HTMLElement = HTMLDivElement> = {
  ref: RefObject<T | null>;
  rotateX: MotionValue<number>;
  rotateY: MotionValue<number>;
  /** Pointer position inside the element, 0..1, for sheens and parallax. */
  px: MotionValue<number>;
  py: MotionValue<number>;
};

/**
 * Tilts an element toward the pointer, or with the phone's gyroscope.
 * Springs bring it back to rest when the pointer leaves.
 */
export function useTilt<T extends HTMLElement = HTMLDivElement>(requested = 10): Tilt<T> {
  const allowed = useTiltAllowed();
  const max = allowed ? requested : 0;
  const ref = useRef<T | null>(null);
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const rawPx = useMotionValue(0.5);
  const rawPy = useMotionValue(0.35);
  const rotateX = useSpring(rawX, { stiffness: 140, damping: 16, mass: 0.8 });
  const rotateY = useSpring(rawY, { stiffness: 140, damping: 16, mass: 0.8 });
  const px = useSpring(rawPx, { stiffness: 120, damping: 20 });
  const py = useSpring(rawPy, { stiffness: 120, damping: 20 });

  useEffect(() => {
    const node = ref.current;
    // no tilt asked (or motion turned off): no listeners at all, so a list of photos costs nothing while scrolling
    if (!node || max === 0) return;
    const onMove = (event: PointerEvent) => {
      const box = node.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width;
      const y = (event.clientY - box.top) / box.height;
      rawPx.set(x);
      rawPy.set(y);
      rawY.set((x - 0.5) * 2 * max);
      rawX.set(-(y - 0.5) * 2 * max);
    };
    const onLeave = () => {
      rawX.set(0);
      rawY.set(0);
      rawPx.set(0.5);
      rawPy.set(0.35);
    };
    const onOrientation = (event: DeviceOrientationEvent) => {
      if (event.gamma === null || event.beta === null || event.gamma === undefined || event.beta === undefined) return;
      const gx = Math.max(-1, Math.min(1, event.gamma / 30));
      const gy = Math.max(-1, Math.min(1, (event.beta - 40) / 30));
      rawY.set(gx * max);
      rawX.set(-gy * max);
      rawPx.set(0.5 + gx * 0.4);
      rawPy.set(0.35 + gy * 0.3);
    };
    node.addEventListener("pointermove", onMove, { passive: true });
    node.addEventListener("pointerleave", onLeave);
    // the gyroscope fires sixty times a second: only an element on screen listens to it
    let listening = false;
    const listen = (on: boolean) => {
      if (on === listening) return;
      listening = on;
      if (on) window.addEventListener("deviceorientation", onOrientation, { passive: true });
      else window.removeEventListener("deviceorientation", onOrientation);
    };
    const io = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => listen(entries.some((entry) => entry.isIntersecting))) : null;
    if (io) io.observe(node);
    else listen(true);
    return () => {
      node.removeEventListener("pointermove", onMove);
      node.removeEventListener("pointerleave", onLeave);
      io?.disconnect();
      listen(false);
    };
  }, [max, rawPx, rawPy, rawX, rawY]);

  return { ref, rotateX, rotateY, px, py };
}
