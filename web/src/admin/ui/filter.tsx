import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router";

import { useStaffCopy } from "../../staff/i18n/es";
import { useConfig } from "../../state/config";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import {
  bogotaToday,
  clampRange,
  dayLabel,
  filterParams,
  isIsoDate,
  presetRange,
  rangeLabel,
  readFilter,
  RANGE_PRESETS,
  type PanelFilter,
  type RangePreset,
} from "../core/range";
import { useStoreName } from "./stores";

export type PanelFilterState = {
  filter: PanelFilter;
  today: string;
  setFilter: (next: Pick<PanelFilter, "from" | "to" | "storeId">) => void;
  /** The query of the analytics routes. */
  rangeQuery: { from: string; to: string; storeId?: string };
  asOfQuery: { to: string; storeId?: string };
  /** Changes whenever the filter does: the key of a load. */
  key: string;
};

/** The filter of the panel, read from and written to the URL (`?desde=&hasta=&sede=`). */
export function usePanelFilter(): PanelFilterState {
  const [params, setParams] = useSearchParams();
  const { stores } = useConfig();
  const today = useMemo(() => bogotaToday(new Date()), []);
  const storeIds = useMemo(() => (stores.length ? stores.map((s) => s.id) : null), [stores]);
  const filter = readFilter(params, today, storeIds);
  const setFilter = useCallback(
    (next: Pick<PanelFilter, "from" | "to" | "storeId">) => setParams(filterParams(next, today), { replace: true }),
    [setParams, today],
  );
  const storePart = filter.storeId ? { storeId: filter.storeId } : {};
  return {
    filter,
    today,
    setFilter,
    rangeQuery: { from: filter.from, to: filter.to, ...storePart },
    asOfQuery: { to: filter.to, ...storePart },
    key: `${filter.from}|${filter.to}|${filter.storeId ?? ""}`,
  };
}

type BarProps = {
  state: PanelFilterState;
  /** `range`: the dates count. `asOf`: only the end date counts (Fidelidad). */
  mode?: "range" | "asOf";
  /** Demografía: the whole programme only. */
  storeDisabled?: boolean;
  /** Server time of the answer on screen. */
  tookMs?: number | null;
};

/**
 * The sticky bar under the staff bar: presets and store as pills on a laptop, one line and a
 * sheet on a phone. Under it, one line saying what is on screen.
 */
export function FilterBar({ state, mode = "range", storeDisabled = false, tookMs = null }: BarProps) {
  const copy = useStaffCopy().admin;
  const storeName = useStoreName();
  const { stores } = useConfig();
  const { filter, today, setFilter } = state;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ from: filter.from, to: filter.to });

  const openSheet = () => {
    setDraft({ from: filter.from, to: filter.to });
    setOpen(true);
  };

  const choosePreset = (preset: RangePreset) => {
    if (preset === "custom") {
      openSheet();
      return;
    }
    setFilter({ ...presetRange(preset, today), storeId: filter.storeId });
  };

  const label = rangeLabel(filter, copy.months, copy.rangeWords);
  const currentYear = Number(today.slice(0, 4));
  const shownRange = mode === "asOf" ? copy.filter.asOf(dayLabel(filter.to, copy.months, currentYear + 1)) : label;
  const draftValid = isIsoDate(draft.from) && isIsoDate(draft.to);

  return (
    <>
      <div className="adm-filter-wrap">
        <Glass strong className="adm-filter" data-testid="admin-filter">
          <div className="adm-filter-pills" role="group" aria-label={copy.filter.dates}>
            {RANGE_PRESETS.map((preset) => (
              <Press
                key={preset}
                type="button"
                quiet
                className="adm-pill"
                aria-pressed={filter.preset === preset}
                onClick={() => choosePreset(preset)}
                data-testid={`admin-filter-preset-${preset}`}
              >
                {copy.filter.presets[preset]}
              </Press>
            ))}
          </div>
          <div className="adm-filter-pills" style={{ flex: "0 0 auto" }}>
            <Press
              type="button"
              quiet
              className="adm-pill outline"
              disabled={storeDisabled}
              onClick={openSheet}
              data-testid="admin-filter-store"
            >
              {storeDisabled || !filter.storeId ? copy.filter.allStores : storeName(filter.storeId)}
            </Press>
          </div>
          <Press type="button" quiet className="adm-filter-summary" onClick={openSheet} data-testid="admin-filter-open">
            <span className="adm-filter-summary-text">
              <strong>{mode === "asOf" || filter.preset === "custom" ? shownRange : copy.filter.presets[filter.preset]}</strong>
              {" · "}
              {storeDisabled || !filter.storeId ? copy.filter.allStores : storeName(filter.storeId)}
            </span>
            <span className="adm-small-button">{copy.filter.change}</span>
          </Press>
        </Glass>
        <div className="adm-scope" data-testid="admin-filter-scope">
          <strong>{shownRange}</strong>
          {" · "}
          {mode === "asOf" ? copy.filter.asOfScope : copy.filter.scope}
          {storeDisabled ? ` · ${copy.filter.storeWideOnly}` : ""}
        </div>
      </div>
      {tookMs !== null && tookMs > 1000 ? (
        <div className="adm-slow" role="status" data-testid="admin-slow">
          {copy.filter.slow}
        </div>
      ) : null}

      <Sheet open={open} onClose={() => setOpen(false)} kicker={copy.filter.filtersTitle} title={label}>
        <div className="adm-form">
          <div className="adm-form-group">
            <div className="adm-form-label">{copy.filter.dates}</div>
            <div className="adm-chips">
              {RANGE_PRESETS.filter((p) => p !== "custom").map((preset) => (
                <Press
                  key={preset}
                  type="button"
                  quiet
                  className="adm-choice"
                  aria-pressed={filter.preset === preset}
                  onClick={() => {
                    setFilter({ ...presetRange(preset, today), storeId: filter.storeId });
                    setOpen(false);
                  }}
                  data-testid={`admin-filter-sheet-preset-${preset}`}
                >
                  {copy.filter.presets[preset]}
                </Press>
              ))}
            </div>
          </div>
          <div className="adm-form-group">
            <div className="adm-form-label">{copy.filter.datesTitle}</div>
            <div className="adm-row-2">
              <label className="adm-form-group">
                <span className="adm-note">{copy.filter.from}</span>
                <input
                  type="date"
                  className="adm-date"
                  value={draft.from}
                  max={today}
                  onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
                  data-testid="admin-filter-from"
                />
              </label>
              <label className="adm-form-group">
                <span className="adm-note">{copy.filter.to}</span>
                <input
                  type="date"
                  className="adm-date"
                  value={draft.to}
                  max={today}
                  onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
                  data-testid="admin-filter-to"
                />
              </label>
            </div>
            <div className="adm-note">{copy.filter.datesHint}</div>
            <Press
              type="button"
              className="ink-button"
              disabled={!draftValid}
              onClick={() => {
                if (!draftValid) return;
                setFilter({ ...clampRange(draft, today), storeId: filter.storeId });
                setOpen(false);
              }}
              data-testid="admin-filter-apply"
            >
              {copy.filter.apply}
            </Press>
          </div>
          {storeDisabled ? (
            <div className="adm-note">{copy.filter.storeWideOnly}</div>
          ) : (
            <div className="adm-form-group">
              <div className="adm-form-label">{copy.filter.store}</div>
              <div className="adm-chips">
                {[null, ...stores.map((s) => s.id)].map((id) => (
                  <Press
                    key={id ?? "all"}
                    type="button"
                    quiet
                    className="adm-choice"
                    aria-pressed={filter.storeId === id}
                    onClick={() => {
                      setFilter({ from: filter.from, to: filter.to, storeId: id });
                      setOpen(false);
                    }}
                    data-testid={`admin-filter-store-${id ?? "all"}`}
                  >
                    {id ? storeName(id) : copy.filter.allStores}
                  </Press>
                ))}
              </div>
            </div>
          )}
        </div>
      </Sheet>
    </>
  );
}
