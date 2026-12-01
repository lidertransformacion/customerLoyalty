import { storeName, type StoreId } from "@/src/data/program";
import { formatMeters } from "@/src/i18n/strings";

import { LAUNCHED_CITIES } from "../core/catalog";
import { distanceMeters, STORE_GEO } from "../core/stores";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { useConfig } from "../state/config";
import { usePresence } from "../state/presence";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";

type Props = { open: boolean; onClose: () => void };

/** "Simulate walking in" is a tool for whoever builds the app. It does not exist in a production build. */
const CAN_SIMULATE = import.meta.env.DEV;

/** The houses, with the distance to each when location is on. A tap makes one the member's own house. */
export function StorePicker({ open, onClose }: Props) {
  const copy = useCopy();
  const { account, dispatch } = useAccount();
  const { stores } = useConfig();
  const presence = usePresence();
  const position = presence.position;
  // where a purchase can already be registered, as the server says
  const earning = new Set(stores.filter((store) => store.pilot).map((store) => store.id));
  // the houses the server has open, by launched city; the nearest first once location is on
  const opened = new Set(stores.map((store) => store.id));
  const groups = LAUNCHED_CITIES.map((city) => {
    const houses = STORE_GEO.filter((store) => store.city === city && (opened.size === 0 || opened.has(store.id))).map((store) => ({ store, meters: position ? distanceMeters(position, store) : null }));
    if (position) houses.sort((a, b) => (a.meters ?? 0) - (b.meters ?? 0));
    return { city, houses, closest: houses[0]?.meters ?? Infinity };
  }).filter((group) => group.houses.length > 0);
  // the city the phone is in goes first
  if (position) groups.sort((a, b) => a.closest - b.closest);

  return (
    <Sheet open={open} onClose={onClose} kicker={copy.stores.pickerKicker} title={copy.stores.pickerTitle}>
      <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.stores.pickerNote}</div>

      {presence.permission !== "granted" ? (
        <div style={{ marginTop: 14, padding: 14, borderRadius: 16, background: "var(--cream)" }}>
          <div style={{ fontWeight: 500 }}>{copy.presence.title}</div>
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 4, lineHeight: 1.4 }}>
            {presence.permission === "denied" ? copy.presence.denied : presence.permission === "unsupported" ? copy.presence.unsupported : copy.presence.ask}
          </div>
          {presence.permission === "idle" || presence.permission === "asking" ? (
            <Press className="ink-button" style={{ marginTop: 10, minHeight: 44 }} onClick={presence.ask} data-testid="presence-ask">
              {copy.presence.allow}
            </Press>
          ) : null}
        </div>
      ) : null}

      {groups.map((group) => (
        <div key={group.city} style={{ marginTop: 18 }} data-testid={`stores-${group.city}`}>
          <div className="kicker">{copy.presence.cities[group.city]}</div>
          {group.houses.map(({ store: geo, meters }) => {
            const store = { id: geo.id };
            const selected = account?.storeId === store.id;
            const simulated = presence.simulated === store.id;
            return (
              <div key={store.id} className="row" style={{ padding: "12px 0", borderTop: "1px solid var(--line)" }}>
                <Press
                  quiet
                  className="grow"
                  style={{ textAlign: "left" }}
                  onClick={() => {
                    dispatch({ type: "chooseStore", storeId: store.id as StoreId });
                    onClose();
                  }}
                  data-testid={`store-${store.id}`}
                >
                  <div className="serif" style={{ fontSize: 19 }}>{storeName(store.id)}</div>
                  <div style={{ fontSize: 13, color: "var(--smoke)" }}>
                    {geo.address}
                    {meters !== null ? ` · ${formatMeters(meters)}` : ""}
                    {selected ? ` · ${copy.stores.selected}` : ""}
                  </div>
                  {earning.has(store.id) ? <div style={{ fontSize: 12, color: "var(--roast)", marginTop: 2 }} data-testid={`store-earns-${store.id}`}>{copy.stores.earnsHere}</div> : null}
                </Press>
                {CAN_SIMULATE ? (
                  <button
                    onClick={() => presence.simulate(simulated ? null : (store.id as StoreId))}
                    className="chip"
                    style={{ background: simulated ? "var(--action)" : "var(--cream)", color: simulated ? "#fff" : "var(--ink)", fontSize: 12 }}
                    data-testid={`simulate-${store.id}`}
                    aria-label={copy.presence.simulate(storeName(store.id))}
                  >
                    {simulated ? copy.presence.stopSimulating : "📍"}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
      {CAN_SIMULATE ? <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 10, lineHeight: 1.4 }}>{copy.presence.demoNote}</div> : null}
    </Sheet>
  );
}
