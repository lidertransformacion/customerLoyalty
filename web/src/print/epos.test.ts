import { describe, expect, it } from "vitest";

import { cleanPrinterIp, eposJob, printerAddress, rasterBase64, readPrinterAnswer, validPrinterIp } from "./epos";

describe("the Epson job", () => {
  it("packs greys into one bit a dot, black below the middle, rows padded to whole bytes", () => {
    // 10 dots wide, 1 row: black, white, black, then white; the second byte has 2 dots and 6 of padding
    const grey = [0, 255, 0, 255, 255, 255, 255, 255, 0, 200];
    const raster = rasterBase64(grey, 10, 1, (binary) => Buffer.from(binary, "binary").toString("base64"));
    expect([...Buffer.from(raster, "base64")]).toEqual([0b10100000, 0b10000000]);
  });

  it("is the SOAP envelope Odoo's point of sale sends, with the width rounded to bytes and a cut", () => {
    const job = eposJob("AAAA", 510, 3);
    expect(job).toContain('<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">');
    expect(job).toContain('<image width="512" height="3" align="center">AAAA</image>');
    expect(job).toContain('<cut type="feed"/>');
    expect(job.startsWith('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>')).toBe(true);
  });

  it("goes to the printer's own service, https first", () => {
    expect(printerAddress("192.168.1.50", true)).toBe("https://192.168.1.50/cgi-bin/epos/service.cgi?devid=local_printer");
    expect(printerAddress("127.0.0.1:9100", false)).toBe("http://127.0.0.1:9100/cgi-bin/epos/service.cgi?devid=local_printer");
  });

  it("reads what the printer answers", () => {
    expect(readPrinterAnswer('<response success="true" code="" status="251658262"/>')).toEqual({ ok: true, paperLow: false });
    expect(readPrinterAnswer(`<response success="true" code="" status="${0x00020000}"/>`)).toEqual({ ok: true, paperLow: true });
    expect(readPrinterAnswer('<response success="false" code="EPTR_COVER_OPEN" status="0"/>')).toMatchObject({ ok: false, problem: "cover" });
    expect(readPrinterAnswer('<response success="false" code="EPTR_REC_EMPTY" status="0"/>')).toMatchObject({ ok: false, problem: "paper" });
    expect(readPrinterAnswer('<response success="false" code="DeviceNotFound" status="0"/>')).toMatchObject({ ok: false, problem: "device" });
    expect(readPrinterAnswer("<html>")).toMatchObject({ ok: false, problem: "other" });
  });

  it("an address is four numbers or a name, with an optional port; a pasted URL is cleaned", () => {
    expect(cleanPrinterIp(" https://192.168.1.50/cgi-bin/x ")).toBe("192.168.1.50");
    expect(validPrinterIp("192.168.1.50")).toBe(true);
    expect(validPrinterIp("epson-bar.local:8008")).toBe(true);
    expect(validPrinterIp("192.168.1.50; rm")).toBe(false);
    expect(validPrinterIp("")).toBe(false);
  });
});
