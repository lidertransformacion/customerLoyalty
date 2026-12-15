import { describe, expect, it } from "vitest";

import "./colombia";
import "./chile";
import { cityCards } from "./cities";

describe("the city chooser", () => {
  it("offers the three Colombian cities, each with its own plate and the size of its menu", () => {
    const cards = cityCards("CO");
    expect(cards.map((card) => card.id)).toEqual(["bogota", "medellin", "cartagena"]);
    for (const card of cards) {
      expect(card.chapters).toBeGreaterThan(10);
      expect(card.products).toBeGreaterThan(50);
      expect(card.photo?.src).toMatch(/^\/menu\/co\/co-(cover|card)-/);
      expect(card.photo?.cutout).toBe(true);
    }
    const [bogota, medellin, cartagena] = cards;
    // Bogotá and Medellín share one printed menu; Cartagena has its own
    expect(medellin!.products).toBe(bogota!.products);
    expect(cartagena!.products).not.toBe(bogota!.products);
    expect(bogota!.photo?.src).toContain("co-card-bogota");
    expect(medellin!.photo?.src).toContain("co-cover-co-signature");
    expect(cartagena!.photo?.src).toContain("co-cover-ctg-co-signature");
    expect(new Set(cards.map((card) => card.photo?.src)).size).toBe(3);
  });

  it("keeps Chile apart", () => {
    expect(cityCards("CL").map((card) => card.id)).toEqual(["santiago"]);
  });
});
