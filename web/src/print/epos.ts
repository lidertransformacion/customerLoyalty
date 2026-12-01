/**
 * The ticket as an Epson printer on the shop's network takes it, the way Odoo's point of sale
 * sends it (point_of_sale/…/epson_printer.js): a drawn ticket in one-bit raster inside an ePOS-Print
 * SOAP envelope, posted to the printer's own web service. Ported from the Sura board.
 *
 * Pure: no window, no DOM. The canvas that draws the ticket and the request that sends it live in
 * `./ticket.ts`.
 */

export { cleanPrinterIp, validPrinterIp } from "@/src/data/rules";

export type TicketLine = { text: string; size: "small" | "normal" | "big" | "huge"; bold?: boolean; align?: "left" | "center"; rule?: boolean; gap?: number };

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

/** The print job: a SOAP envelope with one raster image and a cut. The image width is rounded up to whole bytes, as the raster is. */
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
