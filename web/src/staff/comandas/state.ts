import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { BoardOrderView, CancelOrderRequest, PrinterPaper, StorePrinterView } from "@/src/contract/api";

/** The reasons the bar may choose (never `member` or `expired`, which only the server writes). */
export type StaffCancelReason = CancelOrderRequest["reason"];

import type { ApiFailure } from "../../core/api";
import { cleanPrinterIp, validPrinterIp, type PrintProblem, type PrintResult } from "../../print/epos";
import { drawTicket, printOnEpson, ticketFontsReady } from "../../print/ticket";
import { mayCall } from "../core/access";
import { staffErrorText } from "../i18n/es";
import { useStaff } from "../session";
import { clockSkew, newArrivals, ordersToPrint, readDevicePrinter, sampleOrder, ticketLines, type DevicePrinter, type TicketLabels } from "./core";

/** Every 6 seconds while the board is on screen (5–8 s asked); never while the page is hidden. */
export const BOARD_EVERY_MS = 6000;

const DEVICE_KEY = "libertario-comandas-device-v1";

function readDevice(storeId: string): DevicePrinter {
  try {
    const all = JSON.parse(window.localStorage.getItem(DEVICE_KEY) ?? "{}") as Record<string, unknown>;
    return readDevicePrinter(all[storeId]);
  } catch {
    return { auto: false };
  }
}

function writeDevice(storeId: string, value: DevicePrinter): void {
  try {
    const all = JSON.parse(window.localStorage.getItem(DEVICE_KEY) ?? "{}") as Record<string, unknown>;
    all[storeId] = value;
    window.localStorage.setItem(DEVICE_KEY, JSON.stringify(all));
  } catch {
    /* this device forgets; the board still works until the tab closes */
  }
}

/**
 * The bell for a new order. Browsers only let a page sound after someone has touched it, so the
 * first touch or key on the board wakes the sound up; from then on every new order rings.
 */
let audio: AudioContext | null = null;
function wakeSound(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
  } catch {
    /* no sound on this device */
  }
}

/** «Something came in»: two bright rising notes, a bell with its octave on top, under half a second. */
export function chime(): void {
  const context = audio;
  if (!context || context.state !== "running") return;
  const notes: Array<[number, number, number]> = [
    [0, 1319, 0.11],
    [0.1, 1976, 0.3],
  ];
  for (const [delay, pitch, length] of notes) {
    for (const [multiple, level] of [[1, 0.6], [2, 0.22]] as const) {
      const tone = context.createOscillator();
      const volume = context.createGain();
      tone.type = "sine";
      tone.frequency.value = pitch * multiple;
      volume.gain.setValueAtTime(0.0001, context.currentTime + delay);
      volume.gain.exponentialRampToValueAtTime(level, context.currentTime + delay + 0.008);
      volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + delay + length);
      tone.connect(volume).connect(context.destination);
      tone.start(context.currentTime + delay);
      tone.stop(context.currentTime + delay + length + 0.02);
    }
  }
}

export type BoardAction = "accept" | "deliver" | "return" | "cancel" | "print";
export type Notice = { kind: "error" | "info"; code: string; text?: string };

const EMPTY_PRINTER: StorePrinterView = { ip: null, paper: "80", updatedAt: null, updatedBy: null };

/** The board of a store's bar: the orders as the server has them, the store's printer, and what this device does. */
export function useComandas(labels: TicketLabels & { test: string }, range: "today" | "week") {
  const { api, staff, store } = useStaff();
  const storeId = staff.storeId ?? "";
  const [orders, setOrders] = useState<BoardOrderView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const [printer, setPrinterState] = useState<StorePrinterView>(EMPTY_PRINTER);
  const [device, setDeviceState] = useState<DevicePrinter>(() => readDevice(storeId));
  const [skew, setSkew] = useState(0);
  const [unprinted, setUnprinted] = useState<Record<string, PrintProblem>>({});
  const [busy, setBusy] = useState<Record<string, BoardAction>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [paperLow, setPaperLow] = useState(false);
  const [arrivals, setArrivals] = useState(0);

  const known = useRef<Set<string> | null>(null);
  const tried = useRef(new Set<string>());
  const printing = useRef(false);
  const canSetPrinter = mayCall("orders.setPrinter", staff.role);

  // a new store, a new board
  useEffect(() => {
    known.current = null;
    tried.current = new Set();
    setOrders([]);
    setLoaded(false);
    setDeviceState(readDevice(storeId));
  }, [storeId]);

  useEffect(() => {
    window.addEventListener("pointerdown", wakeSound);
    window.addEventListener("keydown", wakeSound);
    return () => {
      window.removeEventListener("pointerdown", wakeSound);
      window.removeEventListener("keydown", wakeSound);
    };
  }, []);

  const failed = useCallback((error: ApiFailure) => {
    if (error.code === "network" || error.code === "timeout") setOffline(true);
  }, []);

  const refresh = useCallback(async () => {
    if (!storeId) return;
    const result = await api.call("orders.board", { query: { range } });
    if (!result.ok) {
      failed(result.error);
      return;
    }
    setOffline(false);
    setSkew(clockSkew(result.data.serverTime, Date.now()));
    setPrinterState(result.data.printer);
    const fresh = newArrivals(known.current, result.data.items);
    if (fresh.length > 0) {
      chime();
      setArrivals((count) => count + fresh.length);
    }
    known.current = new Set(result.data.items.map((order) => order.id));
    setOrders(result.data.items);
    setLoaded(true);
  }, [api, storeId, range, failed]);

  // the board keeps itself fresh while it is on screen, and asks at once when it comes back
  useEffect(() => {
    if (!storeId) return;
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, BOARD_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [storeId, refresh]);

  const ticketLabels = useMemo<TicketLabels>(() => ({ ...labels, store: store?.name ?? labels.store }), [labels, store?.name]);

  const sendToPrinter = useCallback(
    async (order: BoardOrderView, copy: boolean): Promise<PrintResult> => {
      if (!printer.ip) return { ok: false, problem: "unreachable", code: "" };
      await ticketFontsReady();
      const result = await printOnEpson(drawTicket(ticketLines(order, ticketLabels, copy), printer.paper), printer.ip);
      setUnprinted((current) => {
        const next = { ...current };
        if (result.ok) delete next[order.id];
        else next[order.id] = result.problem;
        return next;
      });
      if (result.ok) setPaperLow(result.paperLow);
      return result;
    },
    [printer.ip, printer.paper, ticketLabels],
  );

  // a new order's ticket comes out by itself on the device that prints; the server gives each ticket to one device only
  useEffect(() => {
    if (!loaded || !device.auto || !printer.ip || printing.current) return;
    const queue = ordersToPrint(orders, tried.current);
    if (queue.length === 0) return;
    printing.current = true;
    void (async () => {
      for (const order of queue) {
        tried.current.add(order.id);
        const claim = await api.call("orders.print", { params: { id: order.id }, body: { kind: "auto" } });
        if (!claim.ok || !claim.data.claimed) continue;
        const result = await sendToPrinter(claim.data.order, false);
        if (!result.ok) await api.call("orders.print", { params: { id: order.id }, body: { kind: "failed" } });
      }
      printing.current = false;
      void refresh();
    })();
  }, [orders, loaded, device.auto, printer.ip, api, sendToPrinter, refresh]);

  const settle = useCallback((id: string) => {
    setBusy((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);

  const put = useCallback((order: BoardOrderView) => {
    setOrders((current) => current.map((entry) => (entry.id === order.id ? order : entry)));
  }, []);

  const act = useCallback(
    async (kind: "accept" | "deliver" | "return" | "cancel", id: string, cancel?: { reason: StaffCancelReason; note?: string }): Promise<boolean> => {
      setBusy((current) => ({ ...current, [id]: kind }));
      const result =
        kind === "accept"
          ? await api.call("orders.accept", { params: { id } })
          : kind === "deliver"
            ? await api.call("orders.deliver", { params: { id } })
            : kind === "return"
              ? await api.call("orders.giveBack", { params: { id } })
              : await api.call("orders.cancel", { params: { id }, body: cancel ?? { reason: "mistake" } });
      settle(id);
      if (result.ok) {
        // the ticket moves at once; the next reading of the board confirms it
        put(result.data.order);
        void refresh();
        return true;
      }
      failed(result.error);
      if (result.error.code === "conflict" || result.error.code === "not_found") setNotice({ kind: "error", code: "gone" });
      else if (result.error.code === "network" || result.error.code === "timeout") setNotice({ kind: "error", code: "network" });
      else setNotice({ kind: "error", code: kind, text: staffErrorText(result.error) });
      void refresh();
      return false;
    },
    [api, settle, put, refresh, failed],
  );

  const reprint = useCallback(
    async (order: BoardOrderView) => {
      if (!printer.ip) {
        setNotice({ kind: "error", code: "noPrinter" });
        return;
      }
      setBusy((current) => ({ ...current, [order.id]: "print" }));
      const result = await sendToPrinter(order, order.printedAt !== null);
      if (result.ok) {
        const recorded = await api.call("orders.print", { params: { id: order.id }, body: { kind: "manual" } });
        if (recorded.ok) put(recorded.data.order);
        setNotice({ kind: "info", code: "printed" });
      } else {
        setNotice({ kind: "error", code: `print-${result.problem}` });
      }
      settle(order.id);
    },
    [printer.ip, sendToPrinter, api, put, settle],
  );

  const setAuto = useCallback(
    (auto: boolean) => {
      const next = { auto };
      writeDevice(storeId, next);
      setDeviceState(next);
    },
    [storeId],
  );

  /** The store's printer, for every device of its bar (lead or admin). */
  const savePrinter = useCallback(
    async (ip: string, paper: PrinterPaper): Promise<{ ok: true } | { ok: false; text: string }> => {
      const clean = cleanPrinterIp(ip);
      const result = await api.call("orders.setPrinter", { body: { ip: clean === "" ? null : clean, paper } });
      if (!result.ok) return { ok: false, text: staffErrorText(result.error) };
      setPrinterState(result.data.printer);
      return { ok: true };
    },
    [api],
  );

  /** A ticket that says the printer answers from this device; then this device prints by itself. */
  const testPrint = useCallback(
    async (ip: string, paper: PrinterPaper): Promise<PrintResult> => {
      await ticketFontsReady();
      const result = await printOnEpson(drawTicket(ticketLines(sampleOrder(new Date(), labels.test), ticketLabels, false), paper), ip);
      if (result.ok) {
        setPaperLow(result.paperLow);
        setAuto(true);
      }
      return result;
    },
    [labels.test, ticketLabels, setAuto],
  );

  return useMemo(
    () => ({
      storeId,
      orders,
      loaded,
      offline,
      skew,
      arrivals,
      refresh,
      accept: (id: string) => act("accept", id),
      deliver: (id: string) => act("deliver", id),
      giveBack: (id: string) => act("return", id),
      cancel: (id: string, reason: StaffCancelReason, note?: string) => act("cancel", id, note ? { reason, note } : { reason }),
      reprint,
      busy,
      unprinted,
      printer,
      printerReady: printer.ip !== null && validPrinterIp(printer.ip),
      canSetPrinter,
      savePrinter,
      device,
      setAuto,
      testPrint,
      paperLow,
      notice,
      clearNotice: () => setNotice(null),
    }),
    [storeId, orders, loaded, offline, skew, arrivals, refresh, act, reprint, busy, unprinted, printer, canSetPrinter, savePrinter, device, setAuto, testPrint, paperLow, notice],
  );
}

export type Board = ReturnType<typeof useComandas>;
