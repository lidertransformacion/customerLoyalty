/**
 * Who gets into the counter page and the panel, read off the contract's own route table.
 * Pure: no window, no DOM. The server enforces all of this again on every call; here it only
 * decides which screen a signed-in person sees.
 */

import { ROUTES, type RouteDef, type StaffRole, type StaffView, type StoreView } from "@/src/contract/api";

export type StaffArea = "barra" | "admin";

export type AreaRule = {
  /** Where the area lives. */
  home: string;
  /** The roles the contract lets into the area's routes. */
  roles: readonly StaffRole[];
  /** The area acts at a store: the session must have chosen one. */
  store: boolean;
};

function ruleOf(home: string, route: RouteDef): AreaRule {
  return { home, roles: route.roles ?? [], store: route.store === true };
}

/** `/barra` is as open as the counter routes (cashier, lead, admin, at a store); `/admin` as the admin routes (admin, no store). */
export const AREA_RULES: Record<StaffArea, AreaRule> = {
  barra: ruleOf("/barra", ROUTES["counter.resolve"]),
  admin: ruleOf("/admin", ROUTES["admin.summary"]),
};

/**
 * `/comandas`, the board of the orders sent from the menu (schema 4): as open as its routes
 * (cashier, lead, admin, at a store). Not one of the two areas: it has its own full-screen frame and
 * its own door (`staff/comandas/entry.tsx`), which asks `gateOf(COMANDAS_RULE, staff)`.
 */
export const COMANDAS_RULE: AreaRule = ruleOf("/comandas", ROUTES["orders.board"]);

/** What `gateFor` answers, for a page with a rule of its own. */
export function gateOf(rule: AreaRule, staff: Pick<StaffView, "role" | "storeId" | "mustChangePassword">): Gate {
  if (staff.mustChangePassword) return "password";
  if (!rule.roles.includes(staff.role)) return "forbidden";
  if (rule.store && !staff.storeId) return "store";
  return "open";
}

/** The staff area a path belongs to, or null for the member's app. */
export function areaOfPath(pathname: string): StaffArea | null {
  for (const area of ["barra", "admin"] as const) {
    const home = AREA_RULES[area].home;
    if (pathname === home || pathname.startsWith(`${home}/`)) return area;
  }
  return null;
}

/**
 * What stands between a signed-in person and an area, in the order the server asks for it:
 * - `password`: they must set their own password first;
 * - `forbidden`: their role does not enter this area;
 * - `store`: the area needs a store and the session has none yet;
 * - `open`: nothing.
 */
export type Gate = "password" | "forbidden" | "store" | "open";

export function gateFor(area: StaffArea, staff: Pick<StaffView, "role" | "storeId" | "mustChangePassword">): Gate {
  const rule = AREA_RULES[area];
  if (staff.mustChangePassword) return "password";
  if (!rule.roles.includes(staff.role)) return "forbidden";
  if (rule.store && !staff.storeId) return "store";
  return "open";
}

/** Whether a role may enter an area at all (to show or hide the way there). */
export function canEnter(area: StaffArea, role: StaffRole): boolean {
  return AREA_RULES[area].roles.includes(role);
}

/** Whether a role is one of those a route of the contract accepts: `mayCall("counter.idSeen", staff.role)`. */
export function mayCall(route: keyof typeof ROUTES, role: StaffRole): boolean {
  const def: RouteDef = ROUTES[route];
  return def.access === "staff" && (def.roles ?? []).includes(role);
}

/** The store this session works at, with its name. Null until one is chosen. */
export function storeOf(staff: Pick<StaffView, "storeId" | "stores">): StoreView | null {
  if (!staff.storeId) return null;
  return staff.stores.find((store) => store.id === staff.storeId) ?? null;
}

/** A username as the server keeps it: no spaces around, lower case. */
export function cleanUsername(value: string): string {
  return value.trim().toLowerCase();
}
