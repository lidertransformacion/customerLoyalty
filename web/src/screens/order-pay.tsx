import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import type { MemberOrderView } from "@/src/contract/api";

import { errorText } from "../core/api";
import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { api } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { HomePage } from "./home-pages";
import "./benefits.css";

/** While the provider decides, the page asks again this often. */
const POLL_MS = 4000;

/** Starts the card payment of an order and sends the phone to the provider's page. False: it could not start. */
export async function startCardPayment(orderId: string): Promise<{ ok: true } | { ok: false; code: string }> {
  const result = await api.call("orders.pay", { params: { id: orderId } });
  if (!result.ok) return { ok: false, code: result.error.code };
  if (result.data.next.kind !== "redirect") return { ok: false, code: "no_redirect" };
  window.location.assign(result.data.next.url);
  return { ok: true };
}

/**
 * `/pedidos/:id/pago` (27-Dec, schema 18): where the provider sends the member back. It asks the
 * server (`GET /me/orders/:id/payment`) until the payment is paid or failed, then says so and leads
 * to the order's receipt, to trying again, or to paying at the bar.
 */
export function OrderPayScreen() {
  const copy = useCopy();
  const words = copy.orderPay;
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const [order, setOrder] = useState<MemberOrderView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!id) return;
    let timer = 0;
    const controller = new AbortController();
    const ask = async () => {
      const result = await api.call("orders.payment", { params: { id }, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!result.ok) {
        setProblem(result.error.code === "not_found" ? words.missing : errorText(copy.errors, result.error));
        return;
      }
      setOrder(result.data.order);
      if (result.data.order.paymentStatus === "pending" && document.visibilityState !== "hidden") timer = window.setTimeout(() => void ask(), POLL_MS);
      else if (result.data.order.paymentStatus === "paid") haptics.success();
    };
    void ask();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        window.clearTimeout(timer);
        void ask();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = async () => {
    if (starting) return;
    setStarting(true);
    const started = await startCardPayment(id);
    setStarting(false);
    if (!started.ok) {
      haptics.warn();
      setProblem(copy.order.cardSoon);
    }
  };

  const status = order?.paymentStatus ?? "pending";
  const title = problem ? words.failedTitle : status === "paid" ? words.paidTitle : status === "pending" ? words.pendingTitle : words.failedTitle;
  const body = problem ?? (status === "paid" ? words.paidBody(order?.code ?? "") : status === "pending" ? words.pendingBody : words.failedBody);

  return (
    <HomePage testId="order-pay" title={title} note={words.kicker}>
      <Glass flat className="op-card" data-testid="order-pay-card" data-status={problem ? "error" : status}>
        <motion.span key={status} className={`op-dot ${problem ? "failed" : status}`} aria-hidden="true" initial={{ scale: 0.6 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 300, damping: 18 }} />
        <div style={{ fontSize: 15, lineHeight: 1.45 }} data-testid="order-pay-body">{body}</div>
        {order ? (
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 8 }}>
            {order.storeName} · {order.code}
          </div>
        ) : null}
      </Glass>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 18 }}>
        {status === "paid" && order ? (
          <Press className="ink-button" onClick={() => navigate(`/table?pedido=${order.id}`)} data-testid="order-pay-see">{words.seeOrder}</Press>
        ) : null}
        {(status === "failed" || problem) && order ? (
          <>
            <Press className="ink-button" onClick={() => void retry()} disabled={starting} data-testid="order-pay-retry">{starting ? copy.order.startingPay : words.retry}</Press>
            <Press className="ghost-button" onClick={() => navigate(`/table?pedido=${order.id}`)} data-testid="order-pay-till">{words.payAtTill}</Press>
          </>
        ) : null}
        {problem && !order ? <Press className="ghost-button" onClick={() => navigate("/home")} data-testid="order-pay-home">{copy.homeSections.tabs.forYou}</Press> : null}
      </div>
    </HomePage>
  );
}

/** `/pedidos/:id/pago/sandbox?payment=…` (development only): the member decides what «the gateway» answers. */
export function OrderPaySandboxScreen() {
  const copy = useCopy();
  const words = copy.orderPay;
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const payment = params.get("payment") ?? "";
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const decide = async (outcome: "approved" | "declined") => {
    setBusy(true);
    const result = await api.call("orders.paySandbox", { params: { id }, body: { outcome } });
    setBusy(false);
    if (!result.ok) {
      setProblem(errorText(copy.errors, result.error));
      return;
    }
    navigate(`/pedidos/${id}/pago`, { replace: true });
  };

  return (
    <HomePage testId="order-pay-sandbox" title={words.sandboxTitle} note={words.sandboxBody}>
      <div className="kicker" style={{ color: "var(--roast)" }}>{words.sandboxKicker}{payment ? ` · ${payment.slice(0, 8)}` : ""}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
        <Press className="ink-button" disabled={busy || !id} onClick={() => void decide("approved")} data-testid="order-sandbox-approve">{words.sandboxApprove}</Press>
        <Press className="ghost-button" disabled={busy || !id} onClick={() => void decide("declined")} data-testid="order-sandbox-decline">{words.sandboxDecline}</Press>
      </div>
      {problem ? <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 12 }}>{problem}</div> : null}
    </HomePage>
  );
}
