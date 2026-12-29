import { useCallback, useEffect, useRef, useState } from "react";

import type { MemberOrderView } from "@/src/contract/api";

import { readVisit, type Visit } from "../core/market";
import { api } from "./config";

/**
 * The member's orders from the menu, as the server has them (`GET /me/orders`), and the notes per
 * line kept on this phone while the order is put together.
 */

// The table's QR opens `/?sede=calle-93&mesa=4`, and the opening screen sends a signed-in member on to
// Home at once, dropping the query: read it here, once, when the app starts. The menu-only build drops this.
if (__APP_FULL__) readVisit();

/** The table's QR of this visit, if the phone came in through one. */
export function currentVisit(): Visit {
  return readVisit();
}

/** Every 6 seconds while an order is open and the page is in front; never while it is hidden. */
export const ORDER_POLL_MS = 6000;

/**
 * The member's open orders and those closed in the last hours. `active`: ask at all (signed in and
 * ordering switched on). It asks once, then every `ORDER_POLL_MS` while an order is open (or `watch`
 * says so: the receipt on screen), and again whenever the page comes back to the front.
 */
export function useMemberOrders(active: boolean, watch = false) {
  const [orders, setOrders] = useState<MemberOrderView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (!active || busy.current) return;
    busy.current = true;
    const result = await api.call("orders.mine");
    busy.current = false;
    if (!result.ok) return;
    setOrders(result.data.items);
    setLoaded(true);
  }, [active]);

  const open = orders.some((order) => order.status === "received");

  useEffect(() => {
    if (!active) return;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [active, refresh]);

  useEffect(() => {
    if (!active || !(open || watch)) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, ORDER_POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, open, watch, refresh]);

  /** An order the phone just sent: shown at once, confirmed by the next reading. */
  const put = useCallback((order: MemberOrderView) => {
    setOrders((current) => [order, ...current.filter((entry) => entry.id !== order.id)]);
    setLoaded(true);
  }, []);

  /**
   * Schema 21: the member calls an unstarted order off. `too_late`: the bar already pressed
   * «Empezar» (or handed it over); the list is read again so the screen shows what happened.
   */
  const cancel = useCallback(
    async (id: string): Promise<"cancelled" | "too_late" | "failed"> => {
      const result = await api.call("orders.cancelMine", { params: { id } });
      if (result.ok) {
        put(result.data.order);
        return "cancelled";
      }
      void refresh();
      return result.error.code === "conflict" ? "too_late" : "failed";
    },
    [put, refresh],
  );

  return { orders, loaded, refresh, put, cancel };
}

const NOTES_KEY = "libertario-order-notes-v1";

function readNotes(): Record<string, string> {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(NOTES_KEY) ?? "{}") as unknown;
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

/** A short note per line ("sin azúcar"), kept on this phone for this visit only. */
export function useOrderNotes() {
  const [notes, setNotes] = useState<Record<string, string>>(readNotes);
  const keep = (next: Record<string, string>) => {
    try {
      window.sessionStorage.setItem(NOTES_KEY, JSON.stringify(next));
    } catch {
      /* the note lives until the screen closes */
    }
    return next;
  };
  const setNote = useCallback((itemId: string, note: string) => setNotes((current) => keep({ ...current, [itemId]: note })), []);
  const clear = useCallback(() => setNotes(keep({})), []);
  return { notes, setNote, clear };
}

const PLAN_KEY = "libertario-order-plan-v1";

/** «Consumir aquí» or «Para llevar», chosen on «Pedidos» right after the house. */
export type OrderWhere = "here" | "togo";
export type OrderPlan = { storeId: string; where: OrderWhere | null };

/** What was decided on «Pedidos» (27-Dec), kept on this phone for this visit: the house the menu opens for and the order goes to, and where it is had. */
export function readOrderPlan(): OrderPlan | null {
  try {
    const raw = window.sessionStorage.getItem(PLAN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OrderPlan>;
    if (typeof parsed.storeId !== "string" || !parsed.storeId) return null;
    return { storeId: parsed.storeId, where: parsed.where === "here" || parsed.where === "togo" ? parsed.where : null };
  } catch {
    return null;
  }
}

/** The house chosen on «Pedidos», if any. */
export function readOrderStore(): string | null {
  return readOrderPlan()?.storeId ?? null;
}

/** Remember the house (and where) the order is for; `null` forgets it all (the order was sent, or the member starts over). */
export function chooseOrderStore(storeId: string | null, where: OrderWhere | null = null): void {
  try {
    if (storeId) window.sessionStorage.setItem(PLAN_KEY, JSON.stringify({ storeId, where } satisfies OrderPlan));
    else window.sessionStorage.removeItem(PLAN_KEY);
  } catch {
    /* the choice lives until the screen closes */
  }
}
