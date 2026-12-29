import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

import type { MemberOrderView } from "@/src/contract/api";

import { clockTime } from "../core/account";
import { canCancel, openOrders, stageOf } from "../core/orders";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { useFlag } from "../state/config";
import { useMemberOrders } from "../state/orders";
import { NotifyAsk } from "../native/notify-ask";
import { useAlert } from "../ui/alert";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Qr } from "../ui/qr";

/** «Mesa 4», «Para recoger» or «Para llevar · recoge 4:35 p. m». */
export function whereOf(order: Pick<MemberOrderView, "mode" | "table" | "pickupAt">, copy: ReturnType<typeof useCopy>, locale = "es-CO"): string {
  if (order.mode === "togo") return order.pickupAt ? copy.orderLive.togoLine(clockTime(order.pickupAt, locale)) : copy.orderLive.togo;
  return order.mode === "table" && order.table !== null ? copy.orderLive.table(order.table) : copy.orderLive.pickup;
}

/**
 * Home, while an order sent from the menu is still at the bar: its code, where it goes and how it
 * goes, kept fresh by asking the server (`GET /me/orders`) every few seconds while the page is in
 * front. Nothing when ordering is off or nothing is open.
 */
export function OpenOrderCard({
  onClosed,
  onOpenChange,
}: {
  /** An open order was handed over or called off (schema 6: Home may ask «¿Cómo estuvo?»). */
  onClosed?: () => void;
  /** 29-Dec: whether the button is on screen, so the page leaves room under its last buttons. */
  onOpenChange?: (open: boolean) => void;
} = {}) {
  const copy = useCopy();
  const navigate = useNavigate();
  const { status } = useAccount();
  const on = useFlag("table_order") && status === "member";
  const { orders } = useMemberOrders(on);
  const open = openOrders(orders);
  const first = open[0];
  const openIds = open.map((order) => order.id).join(",");
  const seen = useRef<string>("");
  useEffect(() => {
    const before = seen.current ? seen.current.split(",") : [];
    seen.current = openIds;
    const now = new Set(openIds ? openIds.split(",") : []);
    if (before.some((id) => !now.has(id))) onClosed?.();
  }, [openIds, onClosed]);
  const shown = on && first !== undefined;
  useEffect(() => {
    onOpenChange?.(shown);
  }, [shown, onOpenChange]);
  return (
    <AnimatePresence>
      {on && first ? (
        <motion.div key="open-order" className="home-order-fab" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 24 }} transition={{ type: "spring", stiffness: 300, damping: 28 }}>
          <Press quiet onClick={() => navigate(`/table?pedido=${first.id}`)} style={{ width: "100%", textAlign: "left" }} aria-label={`${copy.orderLive.homeFab} · ${first.code}`} data-testid="home-open-order">
            <Glass pill flat>
              <span className="serif fab-code" data-testid="home-open-order-code">{first.code}</span>
              <span className="fab-body">
                <span className="fab-text" style={{ fontWeight: 500 }}>
                  {copy.orderLive.homeFab}
                  {open.length > 1 ? <span style={{ fontWeight: 400, color: "rgba(255,255,255,0.78)" }}> · {copy.orderLive.homeMore(open.length - 1)}</span> : null}
                </span>
                <span className="fab-status">
                  <strong data-testid="home-open-order-status">{copy.orderLive.timeline[stageOf(first)]}</strong> · {whereOf(first, copy)} · {first.storeName}
                </span>
              </span>
              <span style={{ fontSize: 16, color: "rgba(255,255,255,0.85)" }}>›</span>
            </Glass>
          </Press>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** The order's timeline (27-Dec): received, being made, ready at the bar (or at the table); or called off. */
type TimelineKey = "received" | "preparing" | "ready" | "cancelled";
export function timelineOf(order: Pick<MemberOrderView, "status" | "createdAt" | "acceptedAt" | "deliveredAt" | "cancelledAt">): { key: TimelineKey; done: boolean; at: string | null }[] {
  if (order.status === "cancelled") {
    return [
      { key: "received", done: true, at: order.createdAt },
      { key: "cancelled", done: true, at: order.cancelledAt },
    ];
  }
  const delivered = order.status === "delivered";
  // schema 21: «En preparación» only once the bar pressed «Empezar» (an order handed over without it counts as made)
  const started = order.acceptedAt !== null || delivered;
  return [
    { key: "received", done: true, at: order.createdAt },
    { key: "preparing", done: started, at: order.acceptedAt },
    { key: "ready", done: delivered, at: delivered ? order.deliveredAt : null },
  ];
}

/** The receipt of an order sent from the menu: its code, the steps Recibido → Entregado (or Anulado), what was asked for. */
export function OrderReceipt({
  order,
  onAgain,
  onDone,
  onCancel,
}: {
  order: MemberOrderView;
  onAgain: () => void;
  onDone: () => void;
  /** Schema 21: calls the order off while the bar has not started it. */
  onCancel?: (id: string) => Promise<"cancelled" | "too_late" | "failed">;
}) {
  const copy = useCopy();
  const { money, market } = useLocale();
  const { say } = useAccount();
  const ask = useAlert();
  const [cancelling, setCancelling] = useState(false);
  const steps = timelineOf(order);
  const atTable = order.mode === "table";
  const stage = stageOf(order);
  const label = (key: TimelineKey) => (key === "ready" && atTable ? copy.orderLive.timeline.readyTable : copy.orderLive.timeline[key]);
  // the current stage, in one line
  const line =
    stage === "received"
      ? copy.orderLive.timelineLine.received
      : stage === "preparing"
        ? copy.orderLive.timelineLine.preparing
        : stage === "ready"
          ? atTable
            ? copy.orderLive.timelineLine.readyTable
            : copy.orderLive.timelineLine.ready
          : order.cancelReason === "member"
            ? copy.orderLive.cancelledByMe
            : order.cancelReason === "expired"
              ? copy.orderLive.expired
              : copy.orderLive.statusLine.cancelled;
  const cancel = async () => {
    if (!onCancel || cancelling) return;
    const sure = await ask({ title: copy.orderLive.cancelTitle, message: copy.orderLive.cancelBody, confirm: copy.orderLive.cancelConfirm, cancel: copy.orderLive.cancelKeep, destructive: true, testId: "order-cancel-ask" });
    if (!sure) return;
    setCancelling(true);
    const outcome = await onCancel(order.id);
    setCancelling(false);
    if (outcome === "cancelled") say(copy.orderLive.cancelled);
    else if (outcome === "too_late") say(copy.orderLive.cancelTooLate, "warn");
    else say(copy.errors.generic, "warn");
  };
  return (
    <div className="scroll pad pad-top" style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }} data-testid="receipt">
      <div className="kicker">{order.storeName} · {whereOf(order, copy, market.locale)}</div>
      <motion.h1 key={order.status} className="serif" style={{ fontSize: 34, margin: "4px 0 0", lineHeight: 1.05 }} data-testid="receipt-title" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
        {copy.orderLive.title[order.status]}
      </motion.h1>
      {order.status === "received" ? (
        <div className="serif-italic" style={{ fontSize: 17, color: "var(--smoke)", marginTop: 8 }}>
          {order.mode === "togo" && order.pickupAt
            ? copy.orderLive.togoReady(clockTime(order.pickupAt, market.locale), order.storeName, order.code)
            : order.mode === "table" && order.table !== null
              ? copy.orderLive.toTable(order.table)
              : copy.orderLive.callOut(order.code)}
        </div>
      ) : null}

      <motion.div initial={{ scale: 0.85, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 220, damping: 20, delay: 0.15 }} style={{ marginTop: 18 }}>
        <Glass lens style={{ padding: 18, display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
          <Qr value={`libertario:order:${order.code}`} size={130} />
          <div className="kicker">{copy.orderLive.code}</div>
          <div className="serif" style={{ fontSize: 40, letterSpacing: 3, lineHeight: 1 }} data-testid="order-code">{order.code}</div>
        </Glass>
      </motion.div>

      <div className="kicker" style={{ marginTop: 22 }}>{copy.orderLive.history}</div>
      <div style={{ display: "flex", alignItems: "flex-start", marginTop: 10, width: "100%", maxWidth: 320 }} data-testid="order-steps">
        {steps.map((step, i) => {
          const tone = step.key === "cancelled" ? "#a8281e" : "var(--brujula-blue)";
          // the stage the order is at now: the last one done, while one is still ahead
          const current = step.done && (steps[i + 1]?.done === false || (i === steps.length - 1 && order.status !== "received"));
          return (
            <div key={step.key} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6, position: "relative" }} data-testid={`order-step-${step.key}`} data-done={step.done} data-current={current || undefined}>
              {i > 0 ? (
                <div style={{ position: "absolute", left: "-50%", right: "50%", top: 9, height: 2, background: "var(--line)" }}>
                  <motion.div style={{ height: "100%", background: tone, transformOrigin: "left" }} animate={{ scaleX: step.done ? 1 : 0 }} transition={{ duration: 0.6 }} />
                </div>
              ) : null}
              <motion.span
                style={{ width: 20, height: 20, borderRadius: 10, border: `2px solid ${tone}`, zIndex: 1, boxSizing: "border-box" }}
                animate={{ background: step.done ? tone : "#ffffff", boxShadow: current && order.status === "received" ? ["0 0 0 0 rgba(30,45,84,0.35)", "0 0 0 10px rgba(30,45,84,0)"] : "0 0 0 0 rgba(30,45,84,0)" }}
                transition={current && order.status === "received" ? { boxShadow: { duration: 1.6, repeat: Number.POSITIVE_INFINITY } } : undefined}
              />
              <span style={{ fontSize: 12.5, lineHeight: 1.2, color: step.done ? "var(--ink)" : "var(--smoke)", fontWeight: step.done ? 500 : 400 }}>{label(step.key)}</span>
              {step.at ? <span style={{ fontSize: 11.5, color: "var(--smoke)", fontVariantNumeric: "tabular-nums" }}>{clockTime(step.at, market.locale)}</span> : null}
            </div>
          );
        })}
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={order.status} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} style={{ fontSize: 14, color: order.status === "cancelled" ? "#a8281e" : "var(--smoke)", marginTop: 12 }} data-testid="order-status">
          {line}
        </motion.div>
      </AnimatePresence>
      {order.status === "received" ? <NotifyAsk /> : null}
      {onCancel && canCancel(order) ? (
        <Press className="ghost-button" style={{ marginTop: 14, color: "#a8281e", borderColor: "rgba(168,40,30,0.35)" }} onClick={() => void cancel()} disabled={cancelling} data-testid="order-cancel">
          {copy.orderLive.cancel}
        </Press>
      ) : null}

      <div style={{ width: "100%", marginTop: 22, textAlign: "left" }}>
        {order.lines.map((line, index) => (
          <div key={index} className="row" style={{ padding: "10px 0", borderTop: "1px solid var(--line)", alignItems: "flex-start" }}>
            <span style={{ color: "var(--smoke)", width: 28 }}>{line.quantity}×</span>
            <span className="grow">
              <span className="serif" style={{ fontSize: 17 }}>{line.name}{line.size ? ` · ${line.size}` : ""}</span>
              {line.note ? <span style={{ display: "block", fontSize: 13, color: "var(--smoke)" }}>{line.note}</span> : null}
            </span>
            <span style={{ fontSize: 14 }}>{money(line.unitPriceCop * line.quantity)}</span>
          </div>
        ))}
        <div className="row" style={{ padding: "12px 0", borderTop: "1px solid var(--ink)", justifyContent: "space-between" }}>
          <span style={{ fontWeight: 500 }}>{copy.orderLive.total}</span>
          <span className="serif" style={{ fontSize: 22 }} data-testid="receipt-total">{money(order.totalCop)}</span>
        </div>
        <div style={{ fontSize: 13, color: order.payment === "card" && order.paymentStatus === "paid" ? "#2f7a4a" : order.payment === "card" && order.paymentStatus === "pending" ? "var(--brujula-blue)" : "var(--smoke)", lineHeight: 1.4 }} data-testid="receipt-payment" data-payment={order.payment} data-payment-status={order.paymentStatus}>
          {order.payment === "card" ? (order.paymentStatus === "paid" ? copy.orderPay.paidLine : order.paymentStatus === "pending" ? copy.orderPay.pendingLine : copy.orderPay.failedLine) : copy.orderLive.payAtTill}
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, width: "100%", marginTop: 22 }}>
        <Press className="ghost-button" onClick={onAgain} data-testid="order-again">{copy.orderLive.again}</Press>
        <Press className="ink-button" onClick={onDone} data-testid="order-done">{copy.orderLive.done}</Press>
      </div>
    </div>
  );
}
