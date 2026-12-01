import { describe, expect, it } from "vitest";

import { csvCell, toCsv } from "./csv";

describe("toCsv", () => {
  it("UTF-8 with a BOM, ';' between cells, CRLF after every row", () => {
    const csv = toCsv(["ID", "Nombre", "Cerezas"], [
      ["a1", "Laura Gómez", 120],
      ["b2", "Ñandú Pérez", 0],
    ]);
    expect(csv).toBe("﻿ID;Nombre;Cerezas\r\na1;Laura Gómez;120\r\nb2;Ñandú Pérez;0\r\n");
  });

  it("quotes a cell with a separator, a quote or a line break, and doubles the quote", () => {
    expect(csvCell("Calle 93; local 2")).toBe('"Calle 93; local 2"');
    expect(csvCell('La "Casa"')).toBe('"La ""Casa"""');
    expect(csvCell("dos\nlíneas")).toBe('"dos\nlíneas"');
    expect(csvCell("dos\r\nlíneas")).toBe('"dos\r\nlíneas"');
    expect(csvCell("sin nada raro")).toBe("sin nada raro");
  });

  it("neutralises a text cell that a spreadsheet would run as a formula", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+573001234567")).toBe("'+573001234567");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("\tcmd")).toBe("'\tcmd");
    expect(csvCell("\rcmd")).toBe("\"'\rcmd\"");
    // only at the start
    expect(csvCell("Ana-María")).toBe("Ana-María");
  });

  it("writes numbers as numbers (a negative one too) and null as an empty cell", () => {
    expect(csvCell(-40)).toBe("-40");
    expect(csvCell(12_500)).toBe("12500");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [[null, -1]])).toBe("﻿a;b\r\n;-1\r\n");
    expect(() => csvCell(Number.NaN)).toThrow();
  });

  it("refuses a row that does not match the headers, and writes only the header line for no rows", () => {
    expect(() => toCsv(["a", "b"], [["x"]])).toThrow();
    expect(toCsv(["a", "b"], [])).toBe("﻿a;b\r\n");
  });
});
