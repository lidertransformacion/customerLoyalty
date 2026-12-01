/**
 * The CSV the panel downloads (`admin.exportMembers`), written the way a Spanish-language Excel
 * opens it with a double click: UTF-8 with a byte-order mark, `;` between cells, CRLF between rows.
 *
 * A cell is quoted when it holds a `;`, a quote or a line break, and a quote inside is doubled.
 * A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`,
 * so a name typed as `=HYPERLINK(...)` is shown as text and never run as a formula. Numbers are
 * written as they are (a negative number is a number, not a formula); `null` is an empty cell.
 */

const BOM = "﻿";
const SEPARATOR = ";";
const NEWLINE = "\r\n";

const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[;"\r\n]/;

export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("A CSV number must be finite");
    return String(value);
  }
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(headers: string[], rows: (string | number | null)[][]): string {
  const lines = [headers.map(csvCell).join(SEPARATOR)];
  for (const row of rows) {
    if (row.length !== headers.length) throw new Error(`A CSV row has ${row.length} cells for ${headers.length} headers`);
    lines.push(row.map(csvCell).join(SEPARATOR));
  }
  return BOM + lines.join(NEWLINE) + NEWLINE;
}
