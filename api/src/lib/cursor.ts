import { apiError } from "./errors";

/**
 * Opaque page cursors: the sort key of the last row of a page, as base64url JSON.
 * Every list is keyset-paged (`WHERE (created_at, id) < (cursor)`), never OFFSET, so a page does
 * not shift when rows arrive while somebody is reading. The client sends back what it was given
 * and never builds one.
 *
 *   const after = decodeCursor(query.cursor, ["string", "string"]);     // [createdAtIso, id] | null
 *   … fetch limit + 1 rows …
 *   return pageOf(rows, limit, (row) => [row.created_at.toISOString(), row.id]);
 */

export type CursorPart = string | number;
type PartKind = "string" | "number";
type PartsOf<K extends readonly PartKind[]> = { [I in keyof K]: K[I] extends "number" ? number : string };

export function encodeCursor(parts: readonly CursorPart[]): string {
  return Buffer.from(JSON.stringify(parts), "utf8").toString("base64url");
}

/** The parts of a cursor, or null when none was sent. A cursor that is not ours is `400 validation_failed`. */
export function decodeCursor<const K extends readonly PartKind[]>(cursor: string | undefined, kinds: K): PartsOf<K> | null {
  if (cursor === undefined) return null;
  const invalid = () => apiError("validation_failed", { fields: { "query.cursor": "invalid" } });
  if (cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parsed) || parsed.length !== kinds.length) throw invalid();
  for (const [index, kind] of kinds.entries()) {
    const part: unknown = parsed[index];
    if (kind === "number" ? !Number.isFinite(part) : typeof part !== "string" || part.length > 64) throw invalid();
  }
  return parsed as PartsOf<K>;
}

/**
 * Cuts `limit + 1` fetched rows down to a page and says where the next one starts.
 * Fetch one row more than the page: its presence is the only sign that there is another page.
 */
export function pageOf<Row>(rows: readonly Row[], limit: number, key: (row: Row) => readonly CursorPart[]): { rows: Row[]; nextCursor: string | null } {
  if (rows.length <= limit) return { rows: [...rows], nextCursor: null };
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: page, nextCursor: last === undefined ? null : encodeCursor(key(last)) };
}
