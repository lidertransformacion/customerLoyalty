/**
 * The bar's board for the Sura orders: what the sheet answers, which tickets are new,
 * which were handed over, and the ticket as the Epson printer wants it.
 * Pure: no window, no DOM. The canvas that draws the ticket lives in `print/ticket.ts`.
 */

export type BoardItem = { name: string; detail: string; quantity: number };

export type BoardOrder = {
  number: number;
  /** When the order came in, ISO. */
  at: string;
  cedula: string;
  name: string;
  area: string;
  items: BoardItem[];
  delivered: boolean;
  /** When it was handed over, ISO, or "". */
  deliveredAt: string;
  /** When a ticket came out of a printer, ISO, or "". */
  printedAt: string;
};

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : typeof value === "number" ? String(value) : "";
}

function cleanItem(value: unknown): BoardItem | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const name = text(item.name, 80);
  const quantity = typeof item.quantity === "number" && item.quantity >= 1 && item.quantity <= 9 ? Math.floor(item.quantity) : 1;
  return name ? { name, detail: text(item.detail, 200), quantity } : null;
}

/** What the sheet sent, kept only if it has the shape of an order. */
export function cleanOrders(value: unknown): BoardOrder[] {
  if (!Array.isArray(value)) return [];
  const orders: BoardOrder[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const number = Number(row.number);
    if (!Number.isInteger(number) || number < 1) continue;
    const items = Array.isArray(row.items) ? row.items.map(cleanItem).filter((item): item is BoardItem => item !== null) : [];
    orders.push({
      number,
      at: text(row.at, 40),
      cedula: text(row.cedula, 15),
      name: text(row.name, 60),
      area: text(row.area, 80),
      items,
      delivered: row.delivered === true,
      deliveredAt: text(row.deliveredAt, 40),
      printedAt: text(row.printedAt, 40),
    });
  }
  return orders;
}

/** The new ones, oldest first: the one that has waited longest is the first to make. */
export function pendingOrders(orders: BoardOrder[]): BoardOrder[] {
  return orders.filter((order) => !order.delivered).sort((a, b) => a.number - b.number);
}

/** The handed-over ones, the latest first. */
export function deliveredOrders(orders: BoardOrder[]): BoardOrder[] {
  return orders.filter((order) => order.delivered).sort((a, b) => (b.deliveredAt || "").localeCompare(a.deliveredAt || "") || b.number - a.number);
}

/** Search by ID number (digits anywhere in it) or by a piece of the name. */
export function searchOrders(orders: BoardOrder[], query: string): BoardOrder[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return orders;
  const digits = clean.replace(/\D/g, "");
  const words = clean.normalize("NFD").replace(/[̀-ͯ]/g, "");
  return orders.filter((order) => {
    if (digits && digits.length === clean.replace(/[\s.]/g, "").length) return order.cedula.includes(digits) || String(order.number) === digits;
    return order.name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").includes(words);
  });
}

/** The day of an ISO moment in the bar's own clock, as yyyy-mm-dd. */
export function dayOf(iso: string, zone = "America/Bogota"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** The hour of an ISO moment in the bar's own clock: «7:42 a. m.». */
export function hourOf(iso: string, zone = "America/Bogota"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-CO", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

/** The day written out, for the ticket: «15 de diciembre de 2026». */
export function dateOf(iso: string, zone = "America/Bogota"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-CO", { timeZone: zone, day: "numeric", month: "long", year: "numeric" }).format(date);
}

/** Day and hour for the history: «25 nov, 7:42 a. m.». */
export function momentOf(iso: string, zone = "America/Bogota"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-CO", { timeZone: zone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

/** Whole minutes an order has waited. */
export function minutesWaiting(order: BoardOrder, now: Date): number {
  const from = new Date(order.at).getTime();
  if (Number.isNaN(from)) return 0;
  return Math.max(0, Math.floor((now.getTime() - from) / 60000));
}

/** An order is «new» during its first minute. */
export function isFresh(order: BoardOrder, now: Date): boolean {
  const from = new Date(order.at).getTime();
  return !Number.isNaN(from) && now.getTime() - from < 60000;
}

/**
 * The orders whose ticket should come out by itself now: new, never printed anywhere,
 * and not already tried from this screen (a printer without paper is not hammered).
 */
export function ordersToPrint(orders: BoardOrder[], tried: ReadonlySet<number>): BoardOrder[] {
  return pendingOrders(orders).filter((order) => !order.printedAt && !tried.has(order.number));
}

/* ───────────────────────────── the agreements ───────────────────────────── */

/** A service of the agreement, as the board tells them apart: the orders of one area, with their own colour and count. */
export type Convenio = { key: string; label: string; color: string };

/** Colours by service; an area none of these names takes one from the tail, always the same for the same name. */
const CONVENIO_COLORS: [RegExp, string][] = [
  [/ejecutiv/i, "#1d2e54"],
  [/ensayo/i, "#6b4c9a"],
  [/arl\b/i, "#7a4328"],
  [/usaqu.*muestra/i, "#6f8f4b"],
  [/muestra/i, "#2f7d6b"],
];
const SPARE_COLORS = ["#2e7d8c", "#b0722b", "#9a3f5c", "#4f6d7a"];

/** The agreement an order belongs to, from the area the guest ordered from («Calle 100 · Chequeos ejecutivos»). */
export function convenioOf(area: string): Convenio {
  const key = area.trim();
  const label = key.includes(" · ") ? key.slice(key.indexOf(" · ") + 3).trim() : key;
  const known = CONVENIO_COLORS.find(([match]) => match.test(key));
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return { key, label: label || "—", color: known ? known[1] : SPARE_COLORS[hash % SPARE_COLORS.length]! };
}

/**
 * The agreements present in these orders, each once, in the order they are first seen (lowest order number first).
 * Two agreements that read the same (both sites have a «Toma de muestras») keep their whole area name as label.
 */
export function conveniosOf(orders: BoardOrder[]): Convenio[] {
  const seen = new Map<string, Convenio>();
  for (const order of [...orders].sort((a, b) => a.number - b.number)) {
    const convenio = convenioOf(order.area);
    if (!convenio.key || seen.has(convenio.key)) continue;
    seen.set(convenio.key, convenio);
  }
  const out = [...seen.values()];
  const labels = new Map<string, number>();
  for (const convenio of out) labels.set(convenio.label, (labels.get(convenio.label) ?? 0) + 1);
  return out.map((convenio) => ((labels.get(convenio.label) ?? 0) > 1 ? { ...convenio, label: convenio.key } : convenio));
}

/** The orders of one agreement, or all of them when none is chosen. */
export function ofConvenio(orders: BoardOrder[], key: string | null): BoardOrder[] {
  return key ? orders.filter((order) => convenioOf(order.area).key === key) : orders;
}

/**
 * Each order's number inside its agreement for that day: the global number stays (#11), and beside it the ticket says
 * it is the first of «Chequeos ejecutivos» today. Counted from what the board holds, by order number, so a day's
 * orders of one agreement go 1, 2, 3… whatever the other agreements did in between.
 */
export function convenioNumbers(orders: BoardOrder[]): Map<number, number> {
  const out = new Map<number, number>();
  const counters = new Map<string, number>();
  for (const order of [...orders].sort((a, b) => a.number - b.number)) {
    const key = `${convenioOf(order.area).key}|${dayOf(order.at)}`;
    const next = (counters.get(key) ?? 0) + 1;
    counters.set(key, next);
    out.set(order.number, next);
  }
  return out;
}

/** What the printed ticket says about the agreement: its name and the order's number in it today; null without an area. */
export function convenioStamp(order: BoardOrder, all: BoardOrder[]): { label: string; number: number } | null {
  if (!order.area.trim()) return null;
  const number = convenioNumbers(all.some((entry) => entry.number === order.number) ? all : [...all, order]).get(order.number) ?? 1;
  return { label: convenioOf(order.area).label, number };
}

/* ───────────────────────────── the ticket ───────────────────────────── */

export type TicketLine = {
  text: string;
  size: "small" | "normal" | "big" | "huge" | "giant";
  bold?: boolean;
  align?: "left" | "center";
  /** A dashed rule instead of text. */
  rule?: boolean;
  /** The house's logo instead of text (the text is what prints if the logo is not in). */
  logo?: boolean;
  /** White on a black band, for what the bar must see first. */
  band?: boolean;
  /** Letters spaced out, for a small caption. */
  spaced?: boolean;
  gap?: number;
};

/** The ticket of an order, top to bottom. `copy` says it is a reprint. */
export function ticketLines(order: BoardOrder, labels: { house: string; client: string; order: string; cedula: string; reprint: string }, copy = false, convenio: { label: string } | null = null): TicketLine[] {
  const lines: TicketLine[] = [
    { text: labels.house, size: "normal", bold: true, align: "center", logo: true },
    { text: labels.client.toUpperCase(), size: "small", align: "center", spaced: true, gap: 6 },
    { text: "", size: "small", rule: true, gap: 12 },
  ];
  if (convenio) {
    // the agreement first, on a black band, then the order's number as always
    // (the agreement's own count of the day is for the board, not the paper)
    lines.push({ text: convenio.label.toUpperCase(), size: "big", bold: true, align: "center", band: true, gap: 4 });
    lines.push({ text: `${labels.order} #${order.number} · ${hourOf(order.at)}`, size: "normal", bold: true, align: "center", gap: 8 });
    lines.push({ text: dateOf(order.at), size: "small", align: "center", gap: 2 });
  } else {
    lines.push({ text: `${labels.order} #${order.number}`, size: "huge", bold: true, align: "center", gap: 6 });
    lines.push({ text: [hourOf(order.at), order.area].filter(Boolean).join(" · "), size: "small", align: "center" });
  }
  lines.push({ text: "", size: "small", rule: true, gap: 12 });
  if (order.name) lines.push({ text: order.name, size: "big", bold: true });
  lines.push({ text: `${labels.cedula} ${order.cedula}`, size: "normal", gap: 4 });
  lines.push({ text: "", size: "small", rule: true, gap: 10 });
  for (const item of order.items) {
    lines.push({ text: `${item.quantity} × ${item.name}`, size: "big", bold: true, gap: 4 });
    for (const part of item.detail ? item.detail.split(" + ") : []) lines.push({ text: `   • ${part}`, size: "normal" });
  }
  if (copy) {
    lines.push({ text: "", size: "small", rule: true, gap: 10 });
    lines.push({ text: labels.reprint, size: "small", align: "center" });
  }
  return lines;
}

/* ───────────────────────────── the Epson printer ───────────────────────────── */

/** Dots across the paper: an 80 mm roll prints 512 here, a 58 mm one 384. */
export const PAPER_DOTS = { "80": 512, "58": 384 } as const;
export type Paper = keyof typeof PAPER_DOTS;

/** Greys of a drawn ticket (one byte a dot, 0 black … 255 white) into the one-bit raster ePOS takes, base64. */
export function rasterBase64(grey: ArrayLike<number>, width: number, height: number, encode: (binary: string) => string): string {
  const across = Math.ceil(width / 8);
  let binary = "";
  for (let y = 0; y < height; y += 1) {
    for (let block = 0; block < across; block += 1) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit += 1) {
        const x = block * 8 + bit;
        if (x < width && (grey[y * width + x] ?? 255) < 128) byte |= 0x80 >> bit;
      }
      binary += String.fromCharCode(byte);
    }
  }
  return encode(binary);
}

/**
 * The print job as Odoo's point of sale sends it (point_of_sale/…/epson_printer.js): a SOAP envelope with
 * one raster image and a cut. The image width is rounded up to whole bytes, as the raster is.
 */
export function eposJob(raster: string, width: number, height: number): string {
  const dots = Math.ceil(width / 8) * 8;
  return (
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
    '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">' +
    `<image width="${dots}" height="${height}" align="center">${raster}</image>` +
    '<cut type="feed"/>' +
    "</epos-print></s:Body></s:Envelope>"
  );
}

/** Where a printer on the bar's network takes its jobs. `secure` is https (the certificate was accepted on this device). */
export function printerAddress(ip: string, secure: boolean): string {
  return `${secure ? "https" : "http"}://${ip}/cgi-bin/epos/service.cgi?devid=local_printer`;
}

/** An address a printer can have: four numbers, or a name on the network, with an optional port. */
export function cleanPrinterIp(textIn: string): string {
  return textIn.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").slice(0, 80);
}
export function validPrinterIp(ip: string): boolean {
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{2,5})?$/i.test(ip);
}

export type PrintProblem = "unreachable" | "cover" | "paper" | "device" | "other";
export type PrintResult = { ok: true; paperLow: boolean } | { ok: false; problem: PrintProblem; code: string };

const PAPER_OUT = 0x00080000;
const PAPER_LOW = 0x00020000;

/** What the printer answered: `<response success="true" code="" status="251658262"/>`. */
export function readPrinterAnswer(body: string): PrintResult {
  const tag = /<response\b[^>]*>/i.exec(body)?.[0];
  if (!tag) return { ok: false, problem: "other", code: "" };
  const attribute = (name: string) => new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? "";
  const status = Number.parseInt(attribute("status"), 10) || 0;
  const code = attribute("code");
  if (attribute("success") === "true") return { ok: true, paperLow: (status & PAPER_LOW) === PAPER_LOW };
  if (code === "EPTR_COVER_OPEN") return { ok: false, problem: "cover", code };
  if (code === "EPTR_REC_EMPTY" || (status & PAPER_OUT) === PAPER_OUT) return { ok: false, problem: "paper", code };
  if (code === "DeviceNotFound") return { ok: false, problem: "device", code };
  return { ok: false, problem: "other", code };
}

/* ───────────────────────────── the sheet ───────────────────────────── */

export type BoardError = "network" | "session" | "credentials" | "locked" | "invoiced" | "missing" | "other";
export type BoardAnswer<T> = ({ ok: true } & T) | { ok: false, error: BoardError };

const ERRORS: Record<string, BoardError> = { sesion: "session", credenciales: "credentials", bloqueado: "locked", facturado: "invoiced", "no existe": "missing" };

/** One call to the sheet's web app. The body goes as text so the browser asks no permission first. */
export async function callBoard(url: string, body: Record<string, unknown>, post: typeof fetch): Promise<BoardAnswer<Record<string, unknown>>> {
  if (!url) return { ok: false, error: "network" };
  try {
    const response = await post(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow" });
    if (!response.ok) return { ok: false, error: "network" };
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") return { ok: false, error: "other" };
    const answer = data as Record<string, unknown>;
    if (answer.ok === true) return { ...answer, ok: true };
    return { ok: false, error: ERRORS[String(answer.error)] ?? "other" };
  } catch {
    return { ok: false, error: "network" };
  }
}
