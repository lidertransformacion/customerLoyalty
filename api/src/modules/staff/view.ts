import type { StaffRole, StaffView } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import type { StoreRow } from "../../db/types";
import { toStoreView } from "../../domain/views";
import { activeStores } from "../core/index";

/** What the views and the store choice need to know about a person. */
export type StaffFace = {
  id: string;
  username: string;
  name: string;
  role: StaffRole;
  mustChangePassword: boolean;
};

/**
 * The stores a person may choose, in display order: every active store for an admin, their own
 * active stores for everybody else. The same rule as `staffMayWorkAt` plus `requireStore`
 * (`http/auth.ts`), so a store offered here is never refused at the counter.
 */
export async function storesFor(db: Queryable, staff: Pick<StaffFace, "id" | "role">): Promise<StoreRow[]> {
  if (staff.role === "admin") return activeStores(db);
  return db
    .selectFrom("stores")
    .innerJoin("staff_stores", "staff_stores.store_id", "stores.id")
    .selectAll("stores")
    .where("staff_stores.staff_id", "=", staff.id)
    .where("stores.active", "=", true)
    .orderBy("stores.sort_order")
    .orderBy("stores.name")
    .execute();
}

/**
 * The store a new session starts at: the one asked for when the person may work there
 * (`null` result means "not allowed": the caller answers `403 store_scope`), the only one they
 * have when they have exactly one, and none otherwise.
 */
export function chooseStore(stores: readonly StoreRow[], wanted: string | undefined): { allowed: true; storeId: string | null } | { allowed: false } {
  if (wanted !== undefined) {
    return stores.some((store) => store.id === wanted) ? { allowed: true, storeId: wanted } : { allowed: false };
  }
  return { allowed: true, storeId: stores.length === 1 ? (stores[0]?.id ?? null) : null };
}

/**
 * The person as the staff pages see them. A session whose store was closed, or taken from the
 * person, reads as "no store chosen": the page asks again instead of failing at the first action.
 */
export function toStaffView(staff: StaffFace, sessionStoreId: string | null, stores: readonly StoreRow[]): StaffView {
  return {
    id: staff.id,
    username: staff.username,
    name: staff.name,
    role: staff.role,
    storeId: sessionStoreId !== null && stores.some((store) => store.id === sessionStoreId) ? sessionStoreId : null,
    stores: stores.map(toStoreView),
    mustChangePassword: staff.mustChangePassword,
  };
}
