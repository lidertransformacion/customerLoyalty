import { storeName } from "@/src/data/program";
import { formatMeters } from "@/src/i18n/strings";

import { LAUNCHED_CITIES } from "../core/catalog";
import { haptics } from "../core/haptics";
import { distanceMeters, STORE_GEO, type StoreGeo } from "../core/stores";
import { useCopy } from "../i18n";
import { useConfig } from "../state/config";
import { usePresence } from "../state/presence";
import { Press } from "../ui/press";
import "./benefits.css";

type Props = {
  /** A house was tapped. */
  onPick: (store: StoreGeo) => void;
  /** One short line under the address («Recibe pedidos desde la app»), or nothing. */
  tag?: (store: StoreGeo) => string | null;
  /** The house marked as chosen. */
  selectedId?: string | null;
  /** `data-testid` of each row: `${testPrefix}-${storeId}`. */
  testPrefix: string;
};

/**
 * Every house of the launched cities, the nearest first when the phone knows where it is, each
 * with its address, its distance and a short tag. Shared by «Pedidos» and «Reservas» (27-Dec).
 */
export function HouseList({ onPick, tag, selectedId, testPrefix }: Props) {
  const copy = useCopy();
  const { stores } = useConfig();
  const presence = usePresence();
  const position = presence.position;
  const opened = new Set(stores.map((store) => store.id));
  const groups = LAUNCHED_CITIES.map((city) => {
    const houses = STORE_GEO.filter((store) => store.city === city && (opened.size === 0 || opened.has(store.id))).map((store) => ({ store, meters: position ? distanceMeters(position, store) : null }));
    if (position) houses.sort((a, b) => (a.meters ?? 0) - (b.meters ?? 0));
    return { city, houses, closest: houses[0]?.meters ?? Infinity };
  }).filter((group) => group.houses.length > 0);
  if (position) groups.sort((a, b) => a.closest - b.closest);

  return (
    <div className="hl" data-testid={`${testPrefix}-list`}>
      {presence.permission === "idle" ? (
        <Press quiet className="hl-locate" onClick={presence.ask} data-testid={`${testPrefix}-locate`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
            <circle cx="12" cy="10" r="2.4" />
          </svg>
          {copy.pedidos.locate}
        </Press>
      ) : null}
      {groups.length === 0 ? <div className="hl-empty" data-testid={`${testPrefix}-empty`}>{copy.pedidos.none}</div> : null}
      {groups.map((group) => (
        <section key={group.city} className="hl-city" data-testid={`${testPrefix}-${group.city}`}>
          <div className="kicker">{copy.presence.cities[group.city]}</div>
          {group.houses.map(({ store, meters }) => {
            const line = tag?.(store) ?? null;
            const selected = selectedId === store.id;
            return (
              <Press
                key={store.id}
                quiet
                className={selected ? "hl-row selected" : "hl-row"}
                onClick={() => {
                  haptics.select();
                  onPick(store);
                }}
                data-testid={`${testPrefix}-${store.id}`}
              >
                {/* the house itself: its official photo (web/public/stores, from libertariocoffee.com) */}
                <span className="hl-photo" aria-hidden="true">
                  <img src={`/stores/${store.id}.webp`} alt="" width={320} height={200} loading="lazy" decoding="async" />
                </span>
                <span className="hl-body">
                  <span className="serif hl-name">{storeName(store.id)}</span>
                  <span className="hl-meta">
                    {store.address}
                    {selected ? ` · ${copy.pedidos.chosen}` : ""}
                  </span>
                  {line ? <span className="hl-tag">{line}</span> : null}
                </span>
                <span className="hl-side">
                  {meters !== null ? <span className="hl-distance" data-testid={`${testPrefix}-${store.id}-distance`}>{formatMeters(meters)}</span> : null}
                  <span className="hl-go" aria-hidden="true">›</span>
                </span>
              </Press>
            );
          })}
        </section>
      ))}
    </div>
  );
}
