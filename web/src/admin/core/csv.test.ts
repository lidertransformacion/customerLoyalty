import { describe, expect, it } from "vitest";

import { csvCell, csvFilename, toCsv } from "./csv";

describe("csv", () => {
  it("starts with a BOM, separates with ; and ends lines with CRLF", () => {
    const text = toCsv(["Día", "Compras"], [["2026-11-30", 12]]);
    expect(text).toBe("﻿Día;Compras\r\n2026-11-30;12\r\n");
  });

  it("quotes what needs quoting", () => {
    expect(csvCell('Zona "G"; norte')).toBe('"Zona ""G""; norte"');
    expect(csvCell("dos\nlíneas")).toBe('"dos\nlíneas"');
  });

  it("neutralises a formula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+57")).toBe("'+57");
    expect(csvCell("@x")).toBe("'@x");
    expect(csvCell("-3")).toBe("'-3");
  });

  it("writes numbers with a decimal comma and leaves negatives as numbers", () => {
    expect(csvCell(83.3)).toBe("83,3");
    expect(csvCell(-40)).toBe("-40");
    expect(csvCell(null)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell(true)).toBe("sí");
  });

  it("makes a safe file name", () => {
    expect(csvFilename(["Brújula", "Resumen por día", "2026-11-01", "2026-11-30"])).toBe("brujula-resumen-por-dia-2026-11-01-2026-11-30.csv");
    expect(csvFilename(["", "  "])).toBe("brujula.csv");
  });
});
