import { STORES, type StoreId } from "@/src/data/program";

import type { CityId } from "./catalog";

/**
 * Where each house sits: the pins of libertariocoffee.com's own Google maps (Bogotá, Medellín,
 * Cartagena), read 2026-12-01, and the address the site prints. Laureles is the one exception:
 * the site links it to Calle 140's pin, so it sits on Diagonal 75 (OpenStreetMap) until
 * operations confirms it (`approximate`).
 *
 * `radius` is the doorway: a phone closer than that is IN the house (Home says «Estás en …»).
 * Houses in Bogotá sit close (Calle 122 Flagship and Specialized are 170 m apart), so it is small;
 * GPS indoors is often 20 to 60 m off.
 */
export type StoreGeo = {
  id: StoreId;
  city: CityId;
  lat: number;
  lng: number;
  radius: number;
  address: string;
  approximate: boolean;
};

/** In the house. */
export const INSIDE_RADIUS_METERS = 75;
/** Kept for the arrival courtesy (dev only): the same doorway. */
export const PROMO_RADIUS_METERS = INSIDE_RADIUS_METERS;
/** Near enough that Home names this house rather than the member's own («A 400 m de …»). */
export const NEARBY_METERS = 1500;

const at = (id: StoreId, city: CityId, lat: number, lng: number, address: string, approximate = false): StoreGeo => ({
  id,
  city,
  lat,
  lng,
  radius: approximate ? 150 : INSIDE_RADIUS_METERS,
  address,
  approximate,
});

export const STORE_GEO: readonly StoreGeo[] = [
  // Bogotá
  at("zona-g", "bogota", 4.6527329, -74.0548704, "Calle 70a # 5-37"),
  at("calle-93", "bogota", 4.6757053, -74.047572, "Calle 93a # 11-49, Parque de la 93"),
  at("calle-85", "bogota", 4.6694287, -74.0536579, "Carrera 13 # 85-13"),
  at("usaquen", "bogota", 4.6957929, -74.0296515, "Calle 119b # 5-43"),
  at("calle-109", "bogota", 4.6942155, -74.0491294, "Calle 109 # 18-39"),
  at("calle-122", "bogota", 4.7018062, -74.0483983, "Calle 122 # 18b-70"),
  at("specialized", "bogota", 4.7014986, -74.0469037, "Calle 122 # 17a-56"),
  at("adidas", "bogota", 4.6671897, -74.0551847, "Calle 82 # 13-20"),
  at("calle-79", "bogota", 4.6624808, -74.0523422, "Calle 79a # 8-82"),
  at("calle-140", "bogota", 4.7209331, -74.0408114, "Calle 140 # 13-61"),
  at("salitre", "bogota", 4.655442, -74.1063097, "Calle 25b # 68b-18"),
  // Medellín
  at("ciudad-del-rio", "medellin", 6.221611, -75.5747651, "Carrera 48 # 18a-33"),
  at("laureles", "medellin", 6.2437109, -75.5954395, "Diagonal 75 # 39cb-20, Laureles", true),
  at("manila", "medellin", 6.2138608, -75.5728475, "Calle 12 # 43e-7, Manila"),
  at("provenza", "medellin", 6.2105477, -75.5671011, "Carrera 38 # 10a-29, Provenza"),
  // Cartagena: listed, not launched
  at("getsemani", "cartagena", 10.4222923, -75.5453651, "Carrera 10 # 30-14, Getsemaní"),
];

export type LatLng = { lat: number; lng: number };

const EARTH_RADIUS = 6371000;

export function distanceMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(h));
}

export type Nearest = { store: StoreGeo; meters: number; inside: boolean };

export function nearestStore(position: LatLng): Nearest {
  let best: Nearest | null = null;
  for (const store of STORE_GEO) {
    const meters = distanceMeters(position, store);
    if (!best || meters < best.meters) {
      best = { store, meters, inside: meters <= store.radius };
    }
  }
  return best!;
}

export function geoById(id: string): StoreGeo {
  return (
    STORE_GEO.find((store) => store.id === id) ??
    STORE_GEO.find((store) => store.id === STORES[0]!.id)!
  );
}
