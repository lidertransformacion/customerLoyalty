import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { PNG } from "pngjs";

import { TIERS, type Tier } from "@/src/data/rules";

import { SEALS_PER_COLLECTION, sealsShown } from "./look";

/**
 * The card's band on both passes: the Apple strip (under the logo row) and the Google hero image.
 * It is the app's own card (`web/src/native/card-stage.tsx`, `forma=franja`): the material, the
 * engraved seal, the card's name and the ten seals, photographed by `scripts/wallet-strips.mjs` with
 * no seal and with all ten. Any count is the empty band with the first seals copied from the full
 * one, pixel for pixel, so the pass shows the seals the member has, as the app does.
 *
 * `strips.json` says where each seal sits (CSS pixels of the band) and the colour along the band's
 * top edge: the pass's background, so the band runs into the rest of the pass.
 */

export type StripKind = "apple" | "google";

type Box = [number, number, number, number];
type BandLayout = { width: number; height: number; scales: number[]; tiers: Record<Tier, { background: string; seals: Box[] }> };
type Layout = Record<StripKind, BandLayout>;

export type Strips = {
  /** Changes whenever the bands are made again: part of the hero image's address, so Google fetches the new one. */
  version: string;
  /** `#rrggbb`: the pass's background for this card. */
  background: (kind: StripKind, tier: Tier) => string;
  /** The scales photographed (Apple: 1, 2, 3; Google: 3). */
  scales: (kind: StripKind) => readonly number[];
  /** The band as a PNG with the seals a member with `stamps` stamps sees (the app's count, 0 to 10). */
  image: (kind: StripKind, tier: Tier, stamps: number, scale: number) => Buffer;
};

const KINDS: readonly StripKind[] = ["apple", "google"];
const CACHE_LIMIT = 64;

function fileName(kind: StripKind, tier: Tier, state: "empty" | "full", scale: number): string {
  return `${kind}-${tier}-${state}${kind === "apple" && scale !== 1 ? `@${scale}x` : ""}.png`;
}

/**
 * Each seal's area in device pixels: across, halfway to its neighbours (so a seal never brings a
 * piece of the next one); down, its box with the rim.
 */
function sealAreas(boxes: Box[], scale: number): { x0: number; x1: number; y0: number; y1: number }[] {
  const centres = boxes.map(([x, , w]) => x + w / 2);
  return boxes.map(([x, y, w, h], i) => {
    const left = i > 0 ? (centres[i - 1]! + centres[i]!) / 2 : x;
    const right = i < boxes.length - 1 ? (centres[i]! + centres[i + 1]!) / 2 : x + w;
    return { x0: Math.floor(left * scale), x1: Math.ceil(right * scale), y0: Math.floor(y * scale), y1: Math.ceil((y + h) * scale) };
  });
}

/** Reads the bands once, at boot. Throws when a file is missing or does not match `strips.json`. */
export function loadStrips(dir: string): Strips {
  const raw = readFileSync(path.join(dir, "strips.json"), "utf8");
  const layout = JSON.parse(raw) as Layout;
  const pngs = new Map<string, PNG>();
  const files = new Map<string, Buffer>();
  const hash = crypto.createHash("sha256").update(raw);
  for (const kind of KINDS) {
    const band = layout[kind];
    if (!band) throw new Error(`${dir}/strips.json has no ${kind} band`);
    for (const tier of TIERS) {
      const seals = band.tiers[tier]?.seals;
      if (!seals || seals.length !== SEALS_PER_COLLECTION) throw new Error(`${dir}/strips.json: ${kind} ${tier} needs ${SEALS_PER_COLLECTION} seals`);
      for (const scale of band.scales) {
        for (const state of ["empty", "full"] as const) {
          const name = fileName(kind, tier, state, scale);
          const buffer = readFileSync(path.join(dir, name));
          hash.update(buffer);
          files.set(name, buffer);
          const png = PNG.sync.read(buffer);
          if (png.width !== Math.round(band.width * scale) || png.height !== Math.round(band.height * scale)) {
            throw new Error(`${dir}/${name} is ${png.width}×${png.height}, not ${band.width}×${band.height} at ${scale}×`);
          }
          pngs.set(name, png);
        }
      }
    }
  }

  const cache = new Map<string, Buffer>();

  return {
    version: hash.digest("hex").slice(0, 12),
    background: (kind, tier) => layout[kind].tiers[tier].background,
    scales: (kind) => layout[kind].scales,
    image(kind, tier, stamps, scale) {
      const count = sealsShown(stamps);
      // no seal and all ten are the photographs themselves, as they came
      const whole = count === 0 ? files.get(fileName(kind, tier, "empty", scale)) : count === SEALS_PER_COLLECTION ? files.get(fileName(kind, tier, "full", scale)) : undefined;
      if (whole) return whole;
      const key = `${kind}-${tier}-${count}-${scale}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const empty = pngs.get(fileName(kind, tier, "empty", scale));
      const full = pngs.get(fileName(kind, tier, "full", scale));
      if (!empty || !full) throw new Error(`No ${kind} band for ${tier} at ${scale}×`);
      const out = new PNG({ width: empty.width, height: empty.height });
      empty.data.copy(out.data);
      for (const area of sealAreas(layout[kind].tiers[tier].seals, scale).slice(0, count)) {
        const x0 = Math.max(0, area.x0);
        const x1 = Math.min(out.width, area.x1);
        for (let y = Math.max(0, area.y0); y < Math.min(out.height, area.y1); y += 1) {
          const start = (y * out.width + x0) * 4;
          full.data.copy(out.data, start, start, start + (x1 - x0) * 4);
        }
      }
      const png = PNG.sync.write(out);
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(key, png);
      return png;
    },
  };
}

/** The hero image's file name in `passes.hero`: the card and the seals shown, nothing about the member. */
export function heroImageName(tier: Tier, stamps: number): string {
  return `${tier}-${sealsShown(stamps)}.png`;
}

/** Reads `heroImageName` back; null for anything else. */
export function parseHeroImageName(name: string): { tier: Tier; seals: number } | null {
  const match = /^([a-z]+)-(\d{1,2})\.png$/.exec(name);
  if (!match || !(TIERS as readonly string[]).includes(match[1]!)) return null;
  const seals = Number(match[2]);
  if (seals > SEALS_PER_COLLECTION) return null;
  return { tier: match[1] as Tier, seals };
}
