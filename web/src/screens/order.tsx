import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import type { MemberOrderView, OrderMode } from "@/src/contract/api";
import { pointsForItem } from "@/src/data/menu";
import { storeName } from "@/src/data/program";
import { ORDER_NOTE_MAX_LENGTH, ORDER_PICKUP_MINUTES } from "@/src/data/rules";

import { clockTime, orderTotal } from "../core/account";
import { errorText } from "../core/api";
import { haptics } from "../core/haptics";
import { buildOrder, orderStore } from "../core/orders";
import { photoSpec } from "../core/photos";
import { distanceMeters, geoById } from "../core/stores";
import { useCopy, useLocale } from "../i18n";
import { LivingPhoto } from "../motion/living-photo";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { api, useConfig, useFlag } from "../state/config";
import { currentVisit, useMemberOrders, useOrderNotes } from "../state/orders";
import { usePresence } from "../state/presence";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { CounterSheet } from "./counter-sheet";
import { OrderReceipt } from "./order-status";

/**
 * The order: what is on it, where it goes (the table's QR, else the house chosen here), pick up or
 * table, a short note per line, send. Then the receipt with the code, which follows the order on the
 * server: Recibido → Entregado (or Anulado).
 *
 * The order is sent for real while the server's `table_order` switch is on (`POST /me/orders`). It
 * is paid at the till as always and moves no cerezas: the cashier registers the purchase at the
 * counter. With the switch off this screen is the guest's list, as before: what they mean to ask for,
 * an estimate of what it earns, and the code for the counter.
 */
export function OrderScreen() {
  const copy = useCopy();
  const { money, market } = useLocale();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { account, status, dispatch, say } = useAccount();
  const catalog = useCatalog();
  const { stores } = useConfig();
  const presence = usePresence();
  const sendOn = useFlag("table_order") && status === "member";
  const [counterOpen, setCounterOpen] = useState(false);
  const visit = useMemo(() => currentVisit(), []);
  // at a table, the table; in a store, the counter; anywhere else, «Pide y recoge» (to go)
  const [mode, setMode] = useState<OrderMode>(visit.table || account?.table ? "table" : visit.storeId || presence.nearest?.inside ? "pickup" : "togo");
  const [pickupIn, setPickupIn] = useState<number>(ORDER_PICKUP_MINUTES[0]);
  const [chosenStore, setChosenStore] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [tableError, setTableError] = useState(false);
  const [noteOpen, setNoteOpen] = useState<string | null>(null);
  const [key, setKey] = useState(() => api.newKey());
  const { notes, setNote, clear: clearNotes } = useOrderNotes();
  const watching = params.get("pedido");
  const { orders, loaded, put } = useMemberOrders(sendOn, watching !== null);

  // the table's QR names the table: it is already typed when the order screen opens
  useEffect(() => {
    if (sendOn && visit.table && account && !account.table) dispatch({ type: "setTable", table: visit.table });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendOn, visit.table, account?.id]);

  // to go: the closest stores first, when the phone knows where it is
  const position = presence.position;
  const pilot = useMemo(() => {
    const open = stores.filter((store) => store.pilot);
    if (!position) return open;
    const far = (id: string) => {
      try {
        return distanceMeters(position, geoById(id));
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    };
    return [...open].sort((a, b) => far(a.id) - far(b.id));
  }, [stores, position]);
  const storeId = orderStore(pilot, {
    chosen: chosenStore,
    visit: visit.storeId,
    nearby: presence.nearest?.inside ? presence.nearest.store.id : null,
    home: account?.storeId ?? null,
  });

  if (!account) {
    return (
      <Screen testId="order">
        <div className="scroll with-tabs pad pad-top" style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", justifyContent: "center", gap: 14 }}>
          <LivingPhoto photo={photoSpec("espresso.jpg")} radius={26} style={{ width: 220, height: 220 }} interactive={false} />
          <div className="serif" style={{ fontSize: 26 }}>{copy.order.needAccount}</div>
          <Press className="ink-button" onClick={() => navigate("/signup")} data-testid="order-signup">{copy.order.createAccount}</Press>
        </div>
      </Screen>
    );
  }

  // the receipt of an order sent from here (or opened from Home)
  const followed: MemberOrderView | undefined = watching ? orders.find((order) => order.id === watching) : undefined;
  if (watching && sendOn) {
    if (followed) {
      return (
        <Screen testId="order-receipt">
          <OrderReceipt order={followed} onAgain={() => navigate("/menu")} onDone={() => navigate("/home")} />
        </Screen>
      );
    }
    if (!loaded) return <Screen testId="order-receipt-loading"><div /></Screen>;
  }

  const lines = account.order
    .map((line) => {
      const item = catalog.items.find((entry) => entry.id === line.itemId);
      return item ? { item, quantity: line.quantity } : null;
    })
    .filter((line): line is NonNullable<typeof line> => line !== null);
  const total = orderTotal(account.order);

  const send = async () => {
    const built = buildOrder({ storeId, mode, table: account.table, lines: account.order, notes, pickupInMinutes: mode === "togo" ? pickupIn : null });
    if (!built.ok) {
      haptics.warn();
      if (built.reason === "table") setTableError(true);
      else say(built.reason === "store" ? copy.orderLive.noStore : built.reason === "pickup_time" ? copy.orderLive.togoWhen : copy.orderLive.empty, "warn");
      return;
    }
    setSending(true);
    const result = await api.call("orders.create", { body: built.request, idempotencyKey: key });
    setSending(false);
    if (!result.ok) {
      haptics.warn();
      const limit = result.error.details.orderLimit;
      say(
        limit === "open_orders"
          ? copy.orderLive.tooManyOpen
          : limit === "hourly"
            ? copy.orderLive.tooMany
            : result.error.code === "store_not_pilot"
              ? copy.orderLive.storeNotPilot
              : errorText(copy.errors, result.error),
        "warn",
      );
      return;
    }
    haptics.success();
    put(result.data.order);
    // the order is at the bar: the list on this phone starts again, with a new key for the next one
    for (const line of account.order) for (let i = 0; i < line.quantity; i += 1) dispatch({ type: "removeFromTable", itemId: line.itemId });
    clearNotes();
    setKey(api.newKey());
    setParams({ pedido: result.data.order.id }, { replace: false });
  };

  return (
    <Screen testId="order">
      <div className="scroll with-tabs">
        <div className="pad pad-top">
          <div className="kicker">{copy.order.kicker} · {storeName(sendOn && storeId ? storeId : account.storeId)}</div>
          <h1 className="serif" style={{ fontSize: 36, margin: "2px 0 0", lineHeight: 1.05 }}>{copy.order.title}</h1>
        </div>

        {lines.length === 0 ? (
          <div className="pad" style={{ marginTop: 30, display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 14 }}>
            <LivingPhoto photo={photoSpec("espresso.jpg")} radius={26} style={{ width: 220, height: 220 }} interactive={false} />
            <div className="serif-italic" style={{ fontSize: 18, color: "var(--smoke)", maxWidth: 280 }}>{copy.order.empty}</div>
            <Press className="ink-button" onClick={() => navigate("/menu")} data-testid="order-go-menu">{copy.order.goToMenu}</Press>
          </div>
        ) : (
          <>
            <div className="pad" style={{ marginTop: 14 }}>
              <AnimatePresence initial={false}>
                {lines.map(({ item, quantity }) => (
                  <motion.div key={item.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} style={{ overflow: "hidden" }}>
                    <div style={{ padding: "12px 0", borderTop: "1px solid var(--line)" }}>
                      <div className="row">
                        <div className="grow">
                          <div className="serif" style={{ fontSize: 18 }}>{item.name}</div>
                          <div style={{ fontSize: 13, color: "var(--smoke)" }}>
                            {money(item.price * quantity)} · {copy.menu.earns(pointsForItem(item) * quantity)}
                          </div>
                        </div>
                        <Glass pill flat style={{ display: "flex", alignItems: "center", background: "var(--cream)" }}>
                          <button onClick={() => dispatch({ type: "removeFromTable", itemId: item.id })} style={{ width: 38, height: 38, fontSize: 20 }} aria-label={copy.order.remove} data-testid={`minus-${item.id}`}>−</button>
                          <motion.span key={quantity} initial={{ scale: 1.4 }} animate={{ scale: 1 }} style={{ minWidth: 18, textAlign: "center", fontWeight: 500 }} data-testid={`qty-${item.id}`}>{quantity}</motion.span>
                          <button onClick={() => dispatch({ type: "addToTable", itemId: item.id })} style={{ width: 38, height: 38, fontSize: 20 }} aria-label={copy.order.add} data-testid={`plus-${item.id}`}>+</button>
                        </Glass>
                      </div>
                      {sendOn ? (
                        noteOpen === item.id || notes[item.id] ? (
                          <input
                            className="order-note"
                            value={notes[item.id] ?? ""}
                            onChange={(event) => setNote(item.id, event.target.value.slice(0, ORDER_NOTE_MAX_LENGTH))}
                            maxLength={ORDER_NOTE_MAX_LENGTH}
                            placeholder={copy.orderLive.notePlaceholder}
                            aria-label={`${copy.orderLive.note} · ${item.name}`}
                            autoFocus={noteOpen === item.id && !notes[item.id]}
                            data-testid={`note-${item.id}`}
                            style={{ marginTop: 8, width: "100%", minHeight: 38, padding: "0 12px", borderRadius: 12, background: "var(--cream)", fontSize: 14 }}
                          />
                        ) : (
                          <button className="chip" onClick={() => setNoteOpen(item.id)} style={{ marginTop: 8, minHeight: 30, fontSize: 12, background: "var(--cream)" }} data-testid={`add-note-${item.id}`}>
                            + {copy.orderLive.note}
                          </button>
                        )
                      ) : null}
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
              <div className="row" style={{ padding: "14px 0", borderTop: "1px solid var(--ink)", justifyContent: "space-between" }}>
                <div>
                  <div style={{ fontWeight: 500 }}>{copy.order.subtotal}</div>
                  <div style={{ fontSize: 13, color: "var(--roast)" }}>{copy.order.earns(total.points)}</div>
                </div>
                <div className="serif" style={{ fontSize: 26 }} data-testid="order-total">{money(total.price)}</div>
              </div>
            </div>

            {!sendOn ? (
              <div className="pad" style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }} data-testid="order-list-note">{copy.order.listNote}</div>
            ) : (
              <>
                {/* where it goes: the table's QR, else the house chosen here */}
                <div className="pad" style={{ marginTop: 6 }}>
                  <div className="kicker">{mode === "togo" ? copy.orderLive.togoWhere : copy.orderLive.where}</div>
                  {pilot.length === 0 ? (
                    <div style={{ fontSize: 14, color: "var(--smoke)", marginTop: 8 }} data-testid="order-no-store">{copy.orderLive.noStore}</div>
                  ) : (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }} role="radiogroup">
                      {pilot.map((store) => (
                        <button
                          key={store.id}
                          role="radio"
                          aria-checked={storeId === store.id}
                          className={`chip${storeId === store.id ? " active" : ""}`}
                          onClick={() => {
                            haptics.select();
                            setChosenStore(store.id);
                          }}
                          data-testid={`order-store-${store.id}`}
                        >
                          {store.name}
                        </button>
                      ))}
                    </div>
                  )}
                  {mode !== "togo" && visit.table && visit.storeId && visit.storeId === storeId ? (
                    <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 8 }} data-testid="order-from-table">{copy.orderLive.fromTable(storeName(visit.storeId), visit.table)}</div>
                  ) : null}
                </div>

                <div className="pad" style={{ marginTop: 16 }}>
                  <div className="kicker">{copy.order.how}</div>
                  {/* «Pide y recoge»: the members' benefit, first and full width */}
                  <Press quiet onClick={() => { haptics.select(); setMode("togo"); }} data-testid="mode-togo" style={{ display: "block", width: "100%", textAlign: "left", marginTop: 10 }}>
                    <Glass flat style={{ padding: 14, background: mode === "togo" ? "rgba(30,45,84,0.1)" : "var(--cream)", outline: mode === "togo" ? "1.5px solid var(--brujula-blue)" : "none", display: "flex", gap: 12, alignItems: "center" }}>
                      <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 20, flexShrink: 0, display: "grid", placeItems: "center", background: "var(--brujula-blue)", color: "#fff" }}>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8h12l-1.2 12.2a1 1 0 0 1-1 .8H8.2a1 1 0 0 1-1-.8z" /><path d="M5 8h14M9 8V6.5A3 3 0 0 1 15 6.5V8" /></svg>
                      </span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 500, fontSize: 15 }}>{copy.orderLive.togo}</span>
                          <span style={{ fontSize: 11, fontWeight: 600, color: "#fff", background: "var(--brujula-blue)", borderRadius: 999, padding: "2px 8px" }}>{copy.orderLive.togoBadge}</span>
                        </span>
                        <span style={{ display: "block", fontSize: 12, color: "var(--smoke)", marginTop: 4, lineHeight: 1.35 }}>{copy.orderLive.togoHint}</span>
                      </span>
                    </Glass>
                  </Press>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
                    {(["pickup", "table"] as const).map((option) => {
                      const selected = mode === option;
                      return (
                        <Press key={option} quiet onClick={() => setMode(option)} data-testid={`mode-${option}`} style={{ textAlign: "left" }}>
                          <Glass flat style={{ padding: 14, minHeight: 96, background: selected ? "rgba(122,67,40,0.12)" : "var(--cream)", outline: selected ? "1.5px solid var(--roast)" : "none" }}>
                            <div style={{ fontWeight: 500, fontSize: 15 }}>{option === "pickup" ? copy.order.pickup : copy.order.table}</div>
                            <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 4, lineHeight: 1.35 }}>
                              {option === "pickup" ? copy.order.pickupHint : copy.order.tableHint(account.table || "—")}
                            </div>
                          </Glass>
                        </Press>
                      );
                    })}
                  </div>
                  <AnimatePresence>
                    {mode === "togo" ? (
                      <motion.div key="when" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} style={{ overflow: "hidden" }}>
                        <div className="kicker" style={{ marginTop: 16 }}>{copy.orderLive.togoWhen}</div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }} role="radiogroup" data-testid="order-pickup-times">
                          {ORDER_PICKUP_MINUTES.map((minutes) => (
                            <button
                              key={minutes}
                              role="radio"
                              aria-checked={pickupIn === minutes}
                              className={`chip${pickupIn === minutes ? " active" : ""}`}
                              onClick={() => {
                                haptics.select();
                                setPickupIn(minutes);
                              }}
                              data-testid={`order-pickup-${minutes}`}
                            >
                              {minutes === ORDER_PICKUP_MINUTES[0] ? copy.orderLive.togoSoon : copy.orderLive.togoIn(minutes)}
                            </button>
                          ))}
                        </div>
                        <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 8 }} data-testid="order-pickup-at">
                          {storeId ? `${storeName(storeId)} · ` : ""}{copy.orderLive.togoAt(clockTime(new Date(Date.now() + pickupIn * 60_000).toISOString(), market.locale))}
                        </div>
                      </motion.div>
                    ) : null}
                    {mode === "table" ? (
                      <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} style={{ overflow: "hidden" }}>
                        <Glass flat className="glass-field" style={{ marginTop: 10, borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: tableError ? "1.5px solid var(--roast)" : "none" }}>
                          <label htmlFor="table-number">{copy.order.tableNumber}</label>
                          <input
                            id="table-number"
                            inputMode="numeric"
                            value={account.table}
                            onChange={(event) => {
                              setTableError(false);
                              dispatch({ type: "setTable", table: event.target.value });
                            }}
                            data-testid="table-number"
                            className="serif"
                            style={{ fontSize: 28 }}
                          />
                        </Glass>
                        {tableError ? <div style={{ fontSize: 13, color: "var(--roast)", margin: "6px 4px 0" }} data-testid="table-error">{copy.orderLive.tableNeeded}</div> : null}
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                  <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 12, lineHeight: 1.4 }} data-testid="order-pay-note">{copy.orderLive.payAtTill}</div>
                </div>
                {/* room for the send button, so the last line is never under it */}
                <div aria-hidden="true" style={{ height: 96 }} />
              </>
            )}
          </>
        )}
      </div>

      {lines.length > 0 ? (
        <div className="dock" style={{ position: "absolute", left: 0, right: 0, bottom: "calc(var(--tabbar) + var(--sab))", padding: "10px 20px 8px", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 45%)", zIndex: 10 }}>
          {sendOn ? (
            <Press className="ink-button" onClick={() => void send()} disabled={sending || !storeId} data-testid="order-send">
              {sending ? copy.orderLive.sending : mode === "togo" ? copy.orderLive.togoSend : copy.orderLive.send}
            </Press>
          ) : (
            <Press className="ink-button" onClick={() => setCounterOpen(true)} data-testid="order-show-counter">
              {copy.order.showAtCounter}
            </Press>
          )}
        </div>
      ) : null}

      <CounterSheet open={counterOpen} onClose={() => setCounterOpen(false)} />
    </Screen>
  );
}
