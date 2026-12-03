import type { PhotoSpec } from "../motion/living-photo";
import { CO_STUDIO_PHOTOS } from "./colombia-studio";

/** Category photography, served from /public/menu. The native app bundles the same files. */
export function photoUrl(name: string): string {
  // the category photographs keep their .jpg names as keys; what is served is the lighter WebP beside them
  return `/menu/${name.replace(/\.jpg$/, ".webp")}`;
}

export const coverPhoto = photoUrl("coffee.jpg");

/** Product renders from the Libertario store, served from /public/products. */
export const PRODUCT_IMAGES: Record<string, string> = {
  PAZ: "/products/paz-1.webp",
  LIBRE: "/products/libre-1.webp",
  ROCK: "/products/rock-1.webp",
  PUNK: "/products/punk-1.webp",
  IMPACTO: "/products/impacto-1.webp",
  COMPETITION: "/products/rock-2.webp",
};

/**
 * The Chile bags: the real store photographs cut off their white (BiRefNet mask, white matte removed from
 * the edge pixels), 713 px tall and @2x 1426 px with alpha, so they float like the renders do.
 * A replaced cut carries a new name (-v2…): the phones keep the old one 90 days.
 */
export const CHILE_PACKS: Record<string, string> = {
  PAZ: "/menu/cl/cl-bag-paz-v2.webp",
  LIBRE: "/menu/cl/cl-bag-libre-v2.webp",
  ROCK: "/menu/cl/cl-bag-rock-v2.webp",
  PUNK: "/menu/cl/cl-bag-punk-v2.webp",
};

export const BRAND = {
  logoWhite: "/brand/logo-white.png",
  logoDark: "/brand/logo.png",
  wordmark: "/brand/logo-light.png",
  isotipoWhite: "/brand/isotipo-white.png",
  isotipoDark: "/brand/isotipo-dark.png",
};

/**
 * How each photograph lives. Every point is a percentage of the photograph
 * itself (not of the frame), so the water lands on the coffee and the steam
 * leaves the cup whatever the size of the card.
 */
export const PHOTOS: Record<string, PhotoSpec> = {
  /** Libertario's own V60 pour, cut out on white (Bogotá print, background removed with BiRefNet). */
  "real-v60": {
    src: "/menu/cl/real-v60.webp",
    mood: "pour",
    cutout: true,
    native: 745,
    fade: { top: 9, right: 7, bottom: 12, left: 4 },
    pours: [{ from: { x: 61, y: 33 }, to: { x: 66, y: 68 }, width: 1.3, color: "water", spiral: 4.5, body: false }],
    steam: [{ x: 58, y: 63 }, { x: 78, y: 64 }, { x: 69, y: 66 }],
  },
  /** The other formats on the Chile print's intro page (October 2026 edition), cut out with the print's own masks. */
  "cl-drip": { src: "/menu/cl/cl-drip.webp", mood: "still", cutout: true, native: 1064 },
  "cl-capsulas-paz": { src: "/menu/cl/cl-capsulas-paz.webp", mood: "still", cutout: true, native: 565 },
  "cl-capsulas-libre": { src: "/menu/cl/cl-capsulas-libre.webp", mood: "still", cutout: true, native: 556 },
  /** Serrano ham and peach toast: its own photograph on the Chile print since the October 2026 edition. */
  "cl-tostada-serrano": { src: "/menu/cl/cl-tostada-serrano.webp", mood: "still", cutout: true, native: 566, glints: [{ x: 64, y: 42 }] },
  "filter.jpg": {
    src: photoUrl("filter.jpg"),
    mood: "pour",
    focus: "50% 40%",
    pours: [{ from: { x: 60.5, y: 33 }, to: { x: 64, y: 70 }, width: 1.7, color: "water", spiral: 5.5, body: false }],
    steam: [{ x: 50, y: 66 }, { x: 72, y: 68 }],
  },
  "matcha.jpg": {
    src: photoUrl("matcha.jpg"),
    mood: "pour",
    focus: "50% 45%",
    pours: [{ from: { x: 55, y: 22 }, to: { x: 54, y: 38 }, width: 2.2, color: "matcha", spiral: 1, speed: 0.8, body: false }],
    steam: [{ x: 22, y: 50 }, { x: 46, y: 66 }],
  },
  "toast.jpg": {
    src: photoUrl("toast.jpg"),
    mood: "pour",
    focus: "50% 50%",
    pours: [{ from: { x: 54, y: 0 }, to: { x: 54, y: 41 }, width: 1.1, color: "honey", spiral: 0.6, speed: 0.35, body: false }],
    steam: [{ x: 38, y: 40 }, { x: 62, y: 50 }],
  },
  "coffee.jpg": {
    src: photoUrl("coffee.jpg"),
    mood: "cold",
    focus: "50% 62%",
    // cold brew does not fizz: only the cold on the glass and on the can
    sweat: [{ x: 10, y: 42, w: 36, h: 44 }, { x: 60, y: 46, w: 28, h: 44 }],
  },
  "drinks.jpg": {
    src: photoUrl("drinks.jpg"),
    mood: "fizz",
    focus: "50% 60%",
    fizz: [{ x: 8, y: 52, w: 20, h: 26 }, { x: 38, y: 36, w: 24, h: 18 }, { x: 74, y: 46, w: 16, h: 32 }],
    sweat: [{ x: 8, y: 50, w: 20, h: 30 }, { x: 74, y: 44, w: 16, h: 36 }],
  },
  "bar.jpg": { src: photoUrl("bar.jpg"), mood: "fizz", focus: "50% 55%", fizz: [{ x: 70, y: 46, w: 20, h: 26 }], sweat: [{ x: 8, y: 62, w: 22, h: 24 }], glints: [{ x: 50, y: 48 }, { x: 80, y: 42 }, { x: 18, y: 66 }] },
  "espresso.jpg": {
    src: photoUrl("espresso.jpg"),
    mood: "hot",
    focus: "50% 50%",
    steam: [{ x: 26, y: 20 }, { x: 66, y: 10 }, { x: 66, y: 33 }, { x: 26, y: 47 }, { x: 68, y: 59 }, { x: 24, y: 73 }, { x: 68, y: 87 }],
  },
  "brunch.jpg": { src: photoUrl("brunch.jpg"), mood: "hot", focus: "50% 55%", steam: [{ x: 46, y: 20 }, { x: 52, y: 26 }, { x: 68, y: 78 }, { x: 74, y: 84 }] },
  "bread.jpg": { src: photoUrl("bread.jpg"), mood: "hot", focus: "50% 55%", steam: [{ x: 74, y: 84 }, { x: 28, y: 54 }, { x: 64, y: 30 }, { x: 16, y: 10 }], sweep: true },
  "sandwiches.jpg": { src: photoUrl("sandwiches.jpg"), mood: "hot", focus: "50% 55%", steam: [{ x: 40, y: 42 }, { x: 58, y: 48 }], glints: [{ x: 62, y: 46 }, { x: 36, y: 60 }], sweep: true },
  "cakes.jpg": { src: photoUrl("cakes.jpg"), mood: "still", focus: "50% 50%", glints: [{ x: 44, y: 28 }, { x: 80, y: 30 }, { x: 60, y: 70 }, { x: 72, y: 62 }], sweep: true },
  "sweet.jpg": { src: photoUrl("sweet.jpg"), mood: "still", focus: "50% 55%", glints: [{ x: 16, y: 48 }, { x: 55, y: 44 }, { x: 86, y: 38 }, { x: 60, y: 56 }], sweep: true },
  "cookies.jpg": { src: photoUrl("cookies.jpg"), mood: "still", focus: "50% 50%", glints: [{ x: 70, y: 16 }, { x: 36, y: 46 }, { x: 66, y: 82 }], sweep: true },
  "granola.jpg": { src: photoUrl("granola.jpg"), mood: "still", focus: "50% 50%", glints: [{ x: 60, y: 22 }, { x: 40, y: 64 }, { x: 72, y: 70 }], sweep: true },
  "bowls.jpg": { src: photoUrl("bowls.jpg"), mood: "still", focus: "50% 55%", glints: [{ x: 70, y: 20 }, { x: 42, y: 70 }, { x: 78, y: 92 }], sweep: true },
};

/** Brand clips from the Libertario site, cut to short square loops in /public/video. */
export const CLIPS: Record<string, PhotoSpec> = {
  roast: { src: "/video/beans.jpg", video: "/video/beans.mp4", mood: "hot", focus: "50% 50%" },
  cherries: { src: "/video/cherries.jpg", video: "/video/cherries.mp4", mood: "still", focus: "50% 50%" },
};

export function photoSpec(name: string): PhotoSpec {
  // The Chile print and studio sets (`chile-photos.ts`, `chile-studio.ts` on the menuColombia branch) are left out:
  // the loyalty app serves the Colombian menu only, whose photographs are `CO_STUDIO_PHOTOS`.
  return PHOTOS[name] ?? CO_STUDIO_PHOTOS[name] ?? { src: photoUrl(name), mood: "still" };
}
