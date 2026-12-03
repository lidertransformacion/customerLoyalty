import type { ReactNode } from "react";

import "./carousel.css";

type Props = { children: ReactNode; gap?: number; padding?: number; testId?: string };

/**
 * A row you throw sideways with the thumb. The phone's own scrolling moves it (on the compositor, with the
 * system's momentum and rubber band), never a JavaScript drag: that is what keeps it fluid on an iPhone.
 * The cards settle on a soft snap.
 */
export function Carousel({ children, gap = 12, padding = 20, testId }: Props) {
  return (
    // Room below for the cards' shadow, pulled back with a negative margin so the rhythm between sections stays.
    <div
      className="carousel"
      style={{ margin: `0 -${padding}px -26px`, padding: `8px ${padding}px 36px`, gap, scrollPaddingInline: padding }}
      data-testid={testId}
    >
      {children}
    </div>
  );
}
