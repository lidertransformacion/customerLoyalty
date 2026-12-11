import { readFileSync } from "node:fs";
import path from "node:path";

import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";

import { TIERS } from "@/src/data/rules";

import { heroImageName, loadStrips, parseHeroImageName } from "../../src/passes/strips";
import { stripsDir } from "./helpers";

/** The card's band for the passes (`src/passes/strips.ts`): the app's own card, with any count of seals. */

const strips = loadStrips(stripsDir());
const layout = JSON.parse(readFileSync(path.join(stripsDir(), "strips.json"), "utf8")) as { apple: { tiers: Record<string, { seals: number[][] }> } };

function pixel(png: PNG, x: number, y: number): [number, number, number] {
  const i = (y * png.width + x) * 4;
  return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!];
}

describe("the bands", () => {
  it("load at every scale, for every card and both wallets, with a version from their bytes", () => {
    expect(strips.scales("apple")).toEqual([1, 2, 3]);
    expect(strips.scales("google")).toEqual([3]);
    expect(strips.version).toMatch(/^[0-9a-f]{12}$/);
    for (const tier of TIERS) {
      expect(strips.background("apple", tier)).toMatch(/^#[0-9a-f]{6}$/);
      expect(strips.background("google", tier)).toMatch(/^#[0-9a-f]{6}$/);
      const apple = PNG.sync.read(strips.image("apple", tier, 0, 2));
      expect([apple.width, apple.height]).toEqual([750, 246]);
      const google = PNG.sync.read(strips.image("google", tier, 0, 3));
      expect([google.width, google.height]).toEqual([1032, 336]);
    }
  });

  it("no seal is the empty band and ten is the full one, byte for byte", () => {
    expect(strips.image("apple", "oro", 0, 2).equals(readFileSync(path.join(stripsDir(), "apple-oro-empty@2x.png")))).toBe(true);
    expect(strips.image("apple", "oro", 10, 2).equals(readFileSync(path.join(stripsDir(), "apple-oro-full@2x.png")))).toBe(true);
    expect(strips.image("google", "negra", 10, 3).equals(readFileSync(path.join(stripsDir(), "google-negra-full.png")))).toBe(true);
  });

  it("three seals: the first three are the full band's, the rest the empty band's, nothing else touched", () => {
    const three = PNG.sync.read(strips.image("apple", "cafe", 3, 2));
    const empty = PNG.sync.read(readFileSync(path.join(stripsDir(), "apple-cafe-empty@2x.png")));
    const full = PNG.sync.read(readFileSync(path.join(stripsDir(), "apple-cafe-full@2x.png")));
    const seals = layout.apple.tiers.cafe!.seals;
    const centre = (i: number): [number, number] => [Math.round((seals[i]![0]! + seals[i]![2]! / 2) * 2), Math.round((seals[i]![1]! + seals[i]![3]! / 2) * 2)];
    for (const i of [0, 1, 2]) expect(pixel(three, ...centre(i))).toEqual(pixel(full, ...centre(i)));
    for (const i of [3, 4, 9]) expect(pixel(three, ...centre(i))).toEqual(pixel(empty, ...centre(i)));
    // a pressed seal differs from an empty one, so the copy is seen
    expect(pixel(full, ...centre(0))).not.toEqual(pixel(empty, ...centre(0)));
    // the name, above the seals, is the empty band's
    expect(pixel(three, 60, 40)).toEqual(pixel(empty, 60, 40));
  });

  it("counts the collection as the app does: 11 shows 1, 20 shows 10, and the same count is one image", () => {
    expect(strips.image("apple", "plata", 11, 1).equals(strips.image("apple", "plata", 1, 1))).toBe(true);
    expect(strips.image("apple", "plata", 20, 1).equals(strips.image("apple", "plata", 10, 1))).toBe(true);
    expect(strips.image("google", "cafe", 4, 3)).toBe(strips.image("google", "cafe", 4, 3));
  });

  it("names the hero image by card and count, and reads only those names back", () => {
    expect(heroImageName("oro", 7)).toBe("oro-7.png");
    expect(heroImageName("oro", 17)).toBe("oro-7.png");
    expect(parseHeroImageName("oro-7.png")).toEqual({ tier: "oro", seals: 7 });
    expect(parseHeroImageName("oro-10.png")).toEqual({ tier: "oro", seals: 10 });
    expect(parseHeroImageName("oro-11.png")).toBeNull();
    expect(parseHeroImageName("platino-1.png")).toBeNull();
    expect(parseHeroImageName("../oro-1.png")).toBeNull();
  });

  it("refuses a folder with a band missing", () => {
    expect(() => loadStrips(path.join(stripsDir(), "..", "apple-model"))).toThrow();
  });
});
