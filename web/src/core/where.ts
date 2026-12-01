import { isLaunched, type CityId } from "./catalog";
import { cityFromPosition } from "./geo";
import { distanceMeters, NEARBY_METERS, STORE_GEO, type LatLng, type StoreGeo } from "./stores";

/**
 * The house Home names under the greeting, from where the phone is. Never a scolding «you are
 * not in a Libertario»: always something useful.
 * - `inside`: the phone is in a house («Estás aquí»).
 * - `near`: a house within `NEARBY_METERS` («A 400 m»).
 * - `far`: in a launched city, every house further: the nearest one («La más cerca, a 3,2 km»).
 * - `soon`: in a city we have mapped but not launched (Cartagena): the member's own house, «Pronto en …».
 * - `elsewhere`: no city of ours: the member's own house, «Aún no estamos en tu ciudad».
 * - `home`: no position (no permission, no fix): the member's own house.
 * Pure: the position comes from the caller.
 */
export type Where =
  | { kind: "inside"; store: StoreGeo }
  | { kind: "near"; store: StoreGeo; meters: number }
  | { kind: "far"; store: StoreGeo; meters: number }
  | { kind: "soon"; city: CityId }
  | { kind: "elsewhere" }
  | { kind: "home" };

export function whereIs(position: LatLng | null): Where {
  if (!position) return { kind: "home" };
  const city = cityFromPosition(position);
  if (!city) return { kind: "elsewhere" };
  if (!isLaunched(city.id)) return { kind: "soon", city: city.id };
  // the nearest house of that city
  let best: { store: StoreGeo; meters: number } | null = null;
  for (const store of STORE_GEO) {
    if (store.city !== city.id) continue;
    const meters = distanceMeters(position, store);
    if (!best || meters < best.meters) best = { store, meters };
  }
  if (!best) return { kind: "elsewhere" };
  if (best.meters <= best.store.radius) return { kind: "inside", store: best.store };
  if (best.meters <= NEARBY_METERS) return { kind: "near", ...best };
  return { kind: "far", ...best };
}
