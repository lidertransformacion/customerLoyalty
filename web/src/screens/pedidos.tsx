import { useState } from "react";
import { useNavigate } from "react-router";

import { storeName } from "@/src/data/program";

import type { StoreGeo } from "../core/stores";
import { useCopy } from "../i18n";
import { useConfig } from "../state/config";
import { chooseOrderStore, readOrderPlan, type OrderWhere } from "../state/orders";
import { Choice, HereIcon, ToGoIcon } from "../ui/choice";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";
import { HomePage } from "./home-pages";
import { HouseList } from "./house-list";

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

  const go = () => {
    if (!picked) return;
    chooseOrderStore(picked.id, where);
    setPicked(null);
    navigate("/menu");
  };

  return (
    <HomePage testId="pedidos-page" title={copy.pedidos.title} note={copy.pedidos.note}>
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
