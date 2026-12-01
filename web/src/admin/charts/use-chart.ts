import { useCallback, useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";

/** The width of the element, measured, so the SVG is drawn at real pixels (text stays crisp). */
export function useWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!node) return;
    const measure = () => setWidth(Math.floor(node.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, width];
}

/** True on a laptop (a pointer that hovers), false on a phone. */
export function useHovers(): boolean {
  const [hovers, setHovers] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    setHovers(window.matchMedia("(hover: hover)").matches);
  }, []);
  return hovers;
}

/**
 * Which mark is selected: by hover or focus on a laptop, by tap on a phone, by the arrow keys.
 * `indexAt(xInsideSvg)` maps a pointer to a mark.
 */
export function useSelection(count: number, indexAt: (x: number, y: number) => number) {
  const [index, setIndex] = useState<number | null>(null);
  const hovers = useHovers();

  useEffect(() => {
    if (index !== null && index >= count) setIndex(null);
  }, [count, index]);

  const fromEvent = useCallback(
    (event: PointerEvent<SVGSVGElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      const i = indexAt(event.clientX - box.left, event.clientY - box.top);
      return i >= 0 && i < count ? i : null;
    },
    [count, indexAt],
  );

  const handlers = {
    tabIndex: 0,
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => {
      if (event.pointerType === "mouse") setIndex(fromEvent(event));
    },
    onPointerLeave: (event: PointerEvent<SVGSVGElement>) => {
      if (event.pointerType === "mouse") setIndex(null);
    },
    onPointerDown: (event: PointerEvent<SVGSVGElement>) => {
      if (event.pointerType !== "mouse") setIndex(fromEvent(event));
    },
    onKeyDown: (event: KeyboardEvent<SVGSVGElement>) => {
      if (count === 0) return;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        setIndex((i) => (i === null ? 0 : Math.min(count - 1, i + 1)));
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        setIndex((i) => (i === null ? count - 1 : Math.max(0, i - 1)));
      } else if (event.key === "Escape") {
        setIndex(null);
      }
    },
    onBlur: () => setIndex(null),
  };

  return { index, setIndex, handlers, hovers };
}

/** Every `step`-th label, so labels never collide: at most one per `minGap` pixels. */
export function labelStep(count: number, width: number, minGap = 56): number {
  if (count <= 0 || width <= 0) return 1;
  const fit = Math.max(1, Math.floor(width / minGap));
  return Math.max(1, Math.ceil(count / fit));
}
