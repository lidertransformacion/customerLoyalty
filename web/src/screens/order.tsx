import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import type { MemberOrderView, OrderMode, OrderPayment } from "@/src/contract/api";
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
import { chooseOrderStore, currentVisit, readOrderPlan, readOrderStore, useMemberOrders, useOrderNotes } from "../state/orders";
import { usePresence } from "../state/presence";
import { Choice, HereIcon, ToGoIcon } from "../ui/choice";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { CounterSheet } from "./counter-sheet";
import { startCardPayment } from "./order-pay";
import { OrderReceipt } from "./order-status";
import "./benefits.css";

/**
 * The steps of the order (27-Dec): what is on it, then how it is paid. Where it is had was answered
 * on «Pedidos» right after the house; the step «where» only appears when it was not (a table's QR,
 * the member's own house), or when the table's number is still missing.
 */
type Step = "items" | "where" | "pay";
/** «Consumir aquí» or «Para llevar». */
type Where = "here" | "togo";

/**
 * The order (27-Dec): what is on it (with a short note per line), then «Con tarjeta» (the
 * provider's page, schema 18) or «En la barra». «Consumir aquí» or «Para llevar» was chosen on
 * «Pedidos» with the house (when it was not, a step asks it here, with when it is collected). The
 * house is the one chosen on «Pedidos», else the table's QR, else where the phone stands, else the
 * member's own. Then the receipt with the code, which follows the order on the server: Recibido →
 * En preparación → Listo (or Anulado).
 *
 * The order is sent for real while the server's `table_order` switch is on (`POST /me/orders`). It
 * moves no cerezas: the cashier registers the purchase at the counter. With the switch off this
 * screen is the guest's list, as before: what they mean to ask for, an estimate of what it earns,
 * and the code for the counter.
 */
export function OrderScreen() {
  const copy = useCopy();
  const { money, market } = useLocale();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { account, status, dispatch, say } = useAccount();
  const catalog = useCatalog();
  const { stores, cardPayments } = useConfig();
  const presence = usePresence();
  const sendOn = useFlag("table_order") && status === "member";
  const paymentsOn = useFlag("payments") && cardPayments;
  const [counterOpen, setCounterOpen] = useState(false);
  const visit = useMemo(() => currentVisit(), []);
  const [step, setStep] = useState<Step>("items");
  const plan = useMemo(() => readOrderPlan(), []);
  // chosen on «Pedidos»; else at a table or in a store, «Consumir aquí»; anywhere else, «Para llevar»
  const [where, setWhere] = useState<Where>(plan?.where ?? (visit.table || account?.table || visit.storeId || presence.nearest?.inside ? "here" : "togo"));
  // the card first (Santiago, 27-Dec); the bar stays one tap away, and is the only way when the provider is off
  const [payment, setPayment] = useState<OrderPayment>("card");
  const [pickupIn, setPickupIn] = useState<number>(ORDER_PICKUP_MINUTES[0]);
  const [chosenStore, setChosenStore] = useState<string | null>(() => readOrderStore());
  const [sending, setSending] = useState(false);
  const [tableError, setTableError] = useState(false);
  // «where» was answered with the house on «Pedidos»: the order is two steps, unless the table's number is missing
  const whereKnown = plan?.where != null && plan.storeId === chosenStore && !tableError;
  const STEPS: readonly Step[] = whereKnown ? ["items", "pay"] : ["items", "where", "pay"];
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

  // the mode the server knows: at the table when one is known, else the counter; to go when taken away
  const mode: OrderMode = where === "togo" ? "togo" : visit.table || account?.table ? "table" : "pickup";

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
        <div className="scroll pad pad-top" style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", justifyContent: "center", gap: 14 }}>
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
          <OrderReceipt order={followed} onAgain={() => navigate("/pedidos")} onDone={() => navigate("/home")} />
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
  const stepIndex = STEPS.indexOf(step);

  const next = () => {
    haptics.select();
    if (step === "items") setStep(whereKnown ? "pay" : "where");
    else if (step === "where") {
      if (mode === "table" && !account.table) {
        setTableError(true);
        return;
      }
      setStep("pay");
    }
  };
  const back = () => {
    haptics.select();
    if (step === "pay") setStep(whereKnown ? "items" : "where");
    else if (step === "where") setStep("items");
    else navigate("/menu");
  };

  const send = async () => {
    const built = buildOrder({ storeId, mode, table: account.table, lines: account.order, notes, pickupInMinutes: mode === "togo" ? pickupIn : null });
    if (!built.ok) {
      haptics.warn();
      if (built.reason === "table") {
        setTableError(true);
        setStep("where");
      } else say(built.reason === "store" ? copy.orderLive.noStore : built.reason === "pickup_time" ? copy.orderLive.togoWhen : copy.orderLive.empty, "warn");
      return;
    }
    const withCard = payment === "card" && paymentsOn;
    setSending(true);
    const result = await api.call("orders.create", { body: { ...built.request, ...(withCard ? { payment: "card" as const } : {}) }, idempotencyKey: key });
    if (!result.ok) {
      setSending(false);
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
    chooseOrderStore(null);
    setKey(api.newKey());
    if (withCard) {
      // the provider's page; when it cannot start, the payment page says so and offers the bar
      const started = await startCardPayment(result.data.order.id);
      setSending(false);
      if (!started.ok) navigate(`/pedidos/${result.data.order.id}/pago`, { replace: true });
      return;
    }
    setSending(false);
    setParams({ pedido: result.data.order.id }, { replace: false });
  };

  // «Para llevar»: when it is collected, on the step «where», or on the pay step when «where» came from «Pedidos»
  const whenBlock = where === "togo" ? (
                <motion.div key="when" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} style={{ overflow: "hidden" }}>
                  <div className="kicker" style={{ marginTop: 16 }}>{copy.orderLive.togoWhen}</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }} role="radiogroup" data-testid="order-pickup-times">
                    {ORDER_PICKUP_MINUTES.map((minutes) => (
                      <button key={minutes} role="radio" aria-checked={pickupIn === minutes} className={`chip${pickupIn === minutes ? " active" : ""}`} onClick={() => { haptics.select(); setPickupIn(minutes); }} data-testid={`order-pickup-${minutes}`}>
                        {minutes === ORDER_PICKUP_MINUTES[0] ? copy.orderLive.togoSoon : copy.orderLive.togoIn(minutes)}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 8 }} data-testid="order-pickup-at">
                    {storeId ? `${storeName(storeId)} · ` : ""}{copy.orderLive.togoAt(clockTime(new Date(Date.now() + pickupIn * 60_000).toISOString(), market.locale))}
                  </div>
                </motion.div>
  ) : null;

  const dockLabel = !sendOn
    ? copy.order.showAtCounter
    : step !== "pay"
      ? copy.order.continue
      : sending
        ? payment === "card" && paymentsOn
          ? copy.order.startingPay
          : copy.orderLive.sending
        : payment === "card" && paymentsOn
          ? copy.order.payNow
          : mode === "togo"
            ? copy.orderLive.togoSend
            : copy.orderLive.send;

  return (
    <Screen testId="order">
      <div className="scroll">
        <div className="pad pad-top">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <div className="kicker" data-testid="order-plan">
              {copy.order.kicker} · {storeName(sendOn && storeId ? storeId : account.storeId)}
              {whereKnown ? ` · ${where === "togo" ? copy.order.toGo : copy.order.here}` : ""}
            </div>
            {sendOn && lines.length > 0 ? (
              <Press quiet onClick={() => navigate("/pedidos")} style={{ fontSize: 13, color: "var(--roast)", fontWeight: 500, minHeight: 32 }} data-testid="order-change-store">
                {whereKnown ? copy.order.changeWhere : copy.order.changeStore}
              </Press>
            ) : null}
          </div>
          <h1 className="serif" style={{ fontSize: 36, margin: "2px 0 0", lineHeight: 1.05 }}>{copy.order.title}</h1>
          {sendOn && lines.length > 0 ? (
            <>
              <div className="os-steps" aria-label={copy.order.step(stepIndex + 1, STEPS.length)} data-testid="order-steps-bar" data-step={step}>
                {STEPS.map((entry, index) => (
                  <span key={entry} className={index <= stepIndex ? "os-step done" : "os-step"} />
                ))}
              </div>
              <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 6 }}>{copy.order.step(stepIndex + 1, STEPS.length)}</div>
            </>
          ) : null}
        </div>

        {lines.length === 0 ? (
          <div className="pad" style={{ marginTop: 30, display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 14 }}>
            <LivingPhoto photo={photoSpec("espresso.jpg")} radius={26} style={{ width: 220, height: 220 }} interactive={false} />
            <div className="serif-italic" style={{ fontSize: 18, color: "var(--smoke)", maxWidth: 280 }}>{copy.order.empty}</div>
            <Press className="ink-button" onClick={() => navigate(readOrderStore() ? "/menu" : "/pedidos")} data-testid="order-go-menu">{copy.order.goToMenu}</Press>
          </div>
        ) : (
          <>
            {/* step 1: what is on it */}
            {step === "items" || !sendOn ? (
              <div className="pad" style={{ marginTop: 14 }} data-testid="order-items">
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
                {sendOn ? (
                  <Press quiet onClick={() => navigate("/menu")} style={{ fontSize: 14, color: "var(--roast)", fontWeight: 500, minHeight: 36 }} data-testid="order-add-more">
                    + {copy.orderLive.again}
                  </Press>
                ) : null}
              </div>
            ) : null}

            {!sendOn ? (
              <div className="pad" style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }} data-testid="order-list-note">{copy.order.listNote}</div>
            ) : null}

            {/* step 2: where it is had */}
            {sendOn && step === "where" ? (
              <motion.div key="where" className="pad" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} style={{ marginTop: 14 }} data-testid="order-where">
                <div className="kicker">{copy.order.whereTitle}</div>
                <Choice
                  on={where === "here"}
                  title={copy.order.here}
                  hint={visit.table || account.table ? copy.order.hereTable(visit.table || account.table) : copy.order.hereHint}
                  testId="where-here"
                  onClick={() => setWhere("here")}
                  icon={HereIcon}
                />
                <Choice
                  on={where === "togo"}
                  title={copy.order.toGo}
                  hint={copy.order.toGoHint}
                  testId="where-togo"
                  onClick={() => setWhere("togo")}
                  icon={ToGoIcon}
                />

                {/* the house, when more than one takes orders and none was chosen on «Pedidos» */}
                {pilot.length === 0 ? (
                  <div style={{ fontSize: 14, color: "var(--smoke)", marginTop: 14 }} data-testid="order-no-store">{copy.orderLive.noStore}</div>
                ) : !chosenStore && pilot.length > 1 ? (
                  <>
                    <div className="kicker" style={{ marginTop: 18 }}>{where === "togo" ? copy.orderLive.togoWhere : copy.orderLive.where}</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }} role="radiogroup">
                      {pilot.map((store) => (
                        <button key={store.id} role="radio" aria-checked={storeId === store.id} className={`chip${storeId === store.id ? " active" : ""}`} onClick={() => { haptics.select(); setChosenStore(store.id); chooseOrderStore(store.id); }} data-testid={`order-store-${store.id}`}>
                          {store.name}
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}

                <AnimatePresence>
                  {whenBlock}
                  {mode === "table" ? (
                    <motion.div key="table" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} style={{ overflow: "hidden" }}>
                      <Glass flat className="glass-field" style={{ marginTop: 14, borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: tableError ? "1.5px solid var(--roast)" : "none" }}>
                        <label htmlFor="table-number">{copy.order.tableNumber}</label>
                        <input id="table-number" inputMode="numeric" value={account.table} onChange={(event) => { setTableError(false); dispatch({ type: "setTable", table: event.target.value }); }} data-testid="table-number" className="serif" style={{ fontSize: 28 }} />
                      </Glass>
                      {tableError ? <div style={{ fontSize: 13, color: "var(--roast)", margin: "6px 4px 0" }} data-testid="table-error">{copy.orderLive.tableNeeded}</div> : null}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </motion.div>
            ) : null}

            {/* step 3: how it is paid */}
            {sendOn && step === "pay" ? (
              <motion.div key="pay" className="pad" initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} style={{ marginTop: 14 }} data-testid="order-pay-step">
                <div className="kicker">{copy.order.payTitle}</div>
                {paymentsOn ? (
                  <Choice
                    on={payment === "card"}
                    title={copy.order.card}
                    hint={copy.order.cardHint}
                    testId="pay-card"
                    onClick={() => setPayment("card")}
                    icon={
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="2.8" y="6" width="18.4" height="13" rx="2.6" />
                        <path d="M2.8 10h18.4M16 15h2.2" />
                      </svg>
                    }
                  />
                ) : (
                  <Choice on={false} title={copy.order.card} hint={copy.order.cardSoon} testId="pay-card" disabled icon={
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2.4" />
                      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
                    </svg>
                  } />
                )}
                <Choice
                  on={payment === "till" || !paymentsOn}
                  title={copy.order.till}
                  hint={copy.order.tillHint}
                  testId="pay-till"
                  onClick={() => setPayment("till")}
                  icon={
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3.5" y="9" width="17" height="10.5" rx="2" />
                      <path d="M7 9V6.5A2.5 2.5 0 0 1 9.5 4h5A2.5 2.5 0 0 1 17 6.5V9M3.5 13.5h17" />
                    </svg>
                  }
                />
                {whereKnown ? <AnimatePresence>{whenBlock}</AnimatePresence> : null}
                <div className="os-summary" data-testid="order-summary">
                  <div className="kicker" style={{ marginBottom: 4 }}>{copy.order.summary}</div>
                  <div>{storeId ? copy.order.storeLine(storeName(storeId)) : ""}</div>
                  <div>{where === "togo" ? `${copy.order.toGo} · ${copy.orderLive.togoAt(clockTime(new Date(Date.now() + pickupIn * 60_000).toISOString(), market.locale))}` : mode === "table" ? copy.order.hereTable(account.table) : copy.order.here}</div>
                  <div>{lines.reduce((sum, line) => sum + line.quantity, 0)} · {money(total.price)}</div>
                  <div style={{ fontSize: 12.5, color: "var(--smoke)", marginTop: 4 }}>{payment === "card" && paymentsOn ? copy.order.cardHint : copy.orderLive.payAtTill}</div>
                </div>
              </motion.div>
            ) : null}

            {/* room for the dock, so the last line is never under it */}
            <div aria-hidden="true" style={{ height: 110 }} />
          </>
        )}
      </div>

      {lines.length > 0 ? (
        <div className="dock" style={{ position: "absolute", left: 0, right: 0, bottom: "var(--sab)", padding: "10px 20px 8px", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 45%)", zIndex: 10, display: "flex", gap: 10 }}>
          {sendOn ? (
            <Press className="ghost-button" style={{ width: "auto", padding: "0 18px" }} onClick={back} disabled={sending} aria-label={copy.order.backStep} data-testid="order-back">
              ‹
            </Press>
          ) : null}
          {!sendOn ? (
            <Press className="ink-button" onClick={() => setCounterOpen(true)} data-testid="order-show-counter">{dockLabel}</Press>
          ) : step !== "pay" ? (
            <Press className="ink-button" onClick={next} data-testid="order-continue">{dockLabel}</Press>
          ) : (
            <Press className="ink-button" onClick={() => void send()} disabled={sending || !storeId} data-testid="order-send">{dockLabel}</Press>
          )}
        </div>
      ) : null}

      <CounterSheet open={counterOpen} onClose={() => setCounterOpen(false)} />
    </Screen>
  );
}
