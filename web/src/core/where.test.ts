import { describe, expect, it } from "vitest";

import { cityFromPosition } from "./geo";
import { geoById, nearestStore, STORE_GEO } from "./stores";
import { whereIs } from "./where";

describe("the houses on the map", () => {
  it("knows every house of Bogotá and Medellín, and Getsemaní in Cartagena", () => {
    const byCity = (city: string) => STORE_GEO.filter((store) => store.city === city).map((store) => store.id);
    expect(byCity("bogota")).toEqual(["zona-g", "calle-93", "calle-85", "usaquen", "calle-109", "calle-122", "specialized", "adidas", "calle-79", "calle-140", "salitre"]);
    expect(byCity("medellin")).toEqual(["ciudad-del-rio", "laureles", "manila", "provenza"]);
    expect(byCity("cartagena")).toEqual(["getsemani"]);
  });

  it("puts each house in its own city", () => {
    for (const store of STORE_GEO) expect(cityFromPosition(store)?.id, store.id).toBe(store.city);
  });

  it("never lets two doorways overlap: a phone inside one house is never inside another", () => {
    for (const store of STORE_GEO) expect(nearestStore(store).store.id, store.id).toBe(store.id);
  });
});

describe("whereIs: the house Home names", () => {
  it("in a house: that house", () => {
    expect(whereIs(geoById("provenza"))).toMatchObject({ kind: "inside", store: { id: "provenza" } });
    // 30 m north of Calle 93
    expect(whereIs({ lat: 4.6757053 + 0.00027, lng: -74.047572 })).toMatchObject({ kind: "inside", store: { id: "calle-93" } });
  });

  it("a few blocks away: the nearest house and how far", () => {
    // about 400 m east of Zona G
    const where = whereIs({ lat: 4.6527329, lng: -74.0548704 + 0.0036 });
    expect(where.kind).toBe("near");
    if (where.kind === "near") {
      expect(where.store.id).toBe("zona-g");
      expect(where.meters).toBeGreaterThan(350);
      expect(where.meters).toBeLessThan(450);
    }
  });

  it("in the city but far from every house: the nearest one and how far", () => {
    // Bogotá, Kennedy: several km from every house
    const where = whereIs({ lat: 4.628, lng: -74.155 });
    expect(where.kind).toBe("far");
    if (where.kind === "far") {
      expect(where.store.id).toBe("salitre");
      expect(where.meters).toBeGreaterThan(1500);
    }
  });

  it("in Cartagena: «soon»; in another city or country: «not yet»; with no position: the member's own house", () => {
    expect(whereIs(geoById("getsemani"))).toEqual({ kind: "soon", city: "cartagena" });
    expect(whereIs({ lat: 3.4516, lng: -76.532 })).toEqual({ kind: "elsewhere" }); // Cali
    expect(whereIs({ lat: -33.45, lng: -70.66 })).toEqual({ kind: "elsewhere" }); // Santiago de Chile
    expect(whereIs(null)).toEqual({ kind: "home" });
  });
});
