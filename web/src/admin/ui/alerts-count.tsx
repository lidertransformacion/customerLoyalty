import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { useStaff } from "../../staff/session";

/**
 * How many «¿Cómo estuvo?» alerts are open (schema 6), for the badge of the side panel. Read once
 * when the panel opens and again whenever a section marks one attended (`refresh`).
 */

type AlertsCount = { open: number; refresh: () => void; set: (open: number) => void };

const Context = createContext<AlertsCount>({ open: 0, refresh: () => undefined, set: () => undefined });

export function AlertsCountProvider({ children }: { children: ReactNode }) {
  const { api } = useStaff();
  const [open, setOpen] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api.call("insights.alerts", { query: { status: "open" }, signal: controller.signal }).then((result) => {
      if (result.ok) setOpen(result.data.open);
    });
    return () => controller.abort();
  }, [api, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return <Context.Provider value={{ open, refresh, set: setOpen }}>{children}</Context.Provider>;
}

export function useAlertsCount(): AlertsCount {
  return useContext(Context);
}
