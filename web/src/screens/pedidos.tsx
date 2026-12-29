import { useState } from "react";
import { useNavigate } from "react-router";

import { storeName } from "@/src/data/program";

import { openOrders, stageOf } from "../core/orders";
import type { StoreGeo } from "../core/stores";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { useConfig, useFlag } from "../state/config";
import { chooseOrderStore, readOrderPlan, useMemberOrders, type OrderWhere } from "../state/orders";
import { Choice, HereIcon, ToGoIcon } from "../ui/choice";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";
import { HomePage } from "./home-pages";
import { HouseList } from "./house-list";
import { whereOf } from "./order-status";

/**
 * «Pedidos» (27-Dec, Santiago's flow): every house first; a tap chooses it and asks, in a sheet,
 * «Consumir aquí» or «Para llevar»; then the menu opens for that house. The order then goes to it
 * (`/table`: what is on it, then how to pay).
 */
export function PedidosScreen() {
  const copy = useCopy();
  const navigate = useNavigate();
  const { stores } = useConfig();
  const taking = new Set(stores.filter((store) => store.pilot).map((store) => store.id));
  const plan = readOrderPlan();
  const [picked, setPicked] = useState<StoreGeo | null>(null);
  const [where, setWhere] = useState<OrderWhere>(plan?.where ?? "here");
  // 29-Dec: the orders at the bar now sit above the houses, each a tap away from its timeline
  const { market } = useLocale();
  const { status } = useAccount();
  const following = useFlag("table_order") && status === "member";
  const { orders } = useMemberOrders(following);
  const open = openOrders(orders);

  const go = () => {
    if (!picked) return;
    chooseOrderStore(picked.id, where);
    setPicked(null);
    navigate("/menu");
  };

  return (
    <HomePage testId="pedidos-page" title={copy.pedidos.title} note={copy.pedidos.note}>
      {open.length > 0 ? (
        <div className="pad" style={{ paddingTop: 0, paddingBottom: 18 }} data-testid="pedidos-open">
          <div className="kicker">{copy.orderLive.openTitle}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
            {open.map((order) => (
              <Press key={order.id} quiet onClick={() => navigate(`/table?pedido=${order.id}`)} style={{ width: "100%", textAlign: "left" }} data-testid={`pedidos-open-${order.code}`}>
                <Glass flat style={{ padding: "12px 16px", borderRadius: 18, display: "flex", alignItems: "center", gap: 12 }}>
                  <span className="serif" style={{ fontSize: 20, letterSpacing: 1, color: "var(--brujula-blue)" }}>{order.code}</span>
                  <span className="grow" style={{ minWidth: 0 }}>
                    <span style={{ display: "block", fontWeight: 500, fontSize: 15 }}>{copy.orderLive.timeline[stageOf(order)]}</span>
                    <span style={{ display: "block", fontSize: 13, color: "var(--smoke)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {order.storeName} · {whereOf(order, copy, market.locale)}
                    </span>
                  </span>
                  <span style={{ fontSize: 16, color: "var(--smoke)" }}>›</span>
                </Glass>
              </Press>
            ))}
          </div>
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 8 }}>{copy.orderLive.openNote}</div>
        </div>
      ) : null}
      <HouseList
        testPrefix="pedidos-store"
        selectedId={plan?.storeId ?? null}
        tag={(store) => (taking.size === 0 || taking.has(store.id) ? copy.pedidos.earnsHere : copy.pedidos.noOrders)}
        onPick={(store) => setPicked(store)}
      />

      {/* the house is chosen: where it is had, then the menu */}
      <Sheet open={picked !== null} onClose={() => setPicked(null)} kicker={picked ? storeName(picked.id) : ""} title={copy.order.whereTitle}>
        <div data-testid="pedidos-where">
          <Choice on={where === "here"} title={copy.order.here} hint={copy.order.hereHint} testId="where-here" onClick={() => setWhere("here")} icon={HereIcon} />
          <Choice on={where === "togo"} title={copy.order.toGo} hint={copy.order.toGoHint} testId="where-togo" onClick={() => setWhere("togo")} icon={ToGoIcon} />
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 10 }}>{copy.pedidos.whereNote}</div>
          <Press className="ink-button" style={{ marginTop: 14 }} onClick={go} data-testid="pedidos-open-menu">{copy.pedidos.openMenu}</Press>
        </div>
      </Sheet>
    </HomePage>
  );
}
