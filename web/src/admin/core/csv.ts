/**
 * CSV of the metric tables, built in the browser from an answer already on screen. Aggregates
 * only: no name, no cedula, no contact. Same shape as the server's member export: UTF-8 with a
 * BOM, `;` between fields and CRLF, so Excel in Spanish opens it with accents and columns right.
 */

export type CsvCell = string | number | boolean | null | undefined;

const BOM = "﻿";

/** A cell, quoted when it needs it, with a leading `= + - @` neutralised so a spreadsheet never runs it. */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value).replace(".", ",") : "";
  if (typeof value === "boolean") return value ? "sí" : "no";
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[";\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [header.map(csvCell).join(";"), ...rows.map((row) => row.map(csvCell).join(";"))];
  return `${BOM}${lines.join("\r\n")}\r\n`;
}

/** `brujula-resumen-por-dia-2026-11-01-a-2026-11-30.csv`. Only letters, digits and dashes. */
export function csvFilename(parts: readonly string[]): string {
  const slug = parts
    .map((p) => p.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""))
    .filter(Boolean)
    .join("-");
  return `${slug || "brujula"}.csv`;
}
