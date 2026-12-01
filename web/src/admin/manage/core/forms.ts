/**
 * What every management form shares: the reasons a field can be refused, the result of checking a
 * draft, and reading the API's `fields` back onto the form's own fields.
 */

export const FIELD_ISSUES = ["required", "invalid", "too_long", "out_of_range", "taken"] as const;
export type FieldIssue = (typeof FIELD_ISSUES)[number];

export type Issues<F extends string> = Partial<Record<F, FieldIssue>>;

export type Checked<T, F extends string> = { ok: true; value: T } | { ok: false; issues: Issues<F> };

export function hasIssues<F extends string>(issues: Issues<F>): boolean {
  return Object.values(issues).some(Boolean);
}

/** The API's reason (`required`, `too_short`, `unknown`…) as one of ours. */
export function issueOf(reason: string): FieldIssue {
  if (reason === "required") return "required";
  if (reason === "too_long") return "too_long";
  if (reason === "out_of_range" || reason === "too_small" || reason === "too_big") return "out_of_range";
  if (reason === "taken") return "taken";
  return "invalid";
}

/**
 * The API's `fields` (`{ "username": "invalid", "content.es.title": "required" }`) on the form's
 * fields. `map` names, for each form field, the API paths that belong to it; a path is matched
 * exactly or as a prefix (`content.es` covers `content.es.title`). Unknown paths are dropped: the
 * form then shows its general error.
 */
export function issuesFromServer<F extends string>(fields: Readonly<Record<string, string>>, map: Readonly<Record<F, readonly string[]>>): Issues<F> {
  const issues: Issues<F> = {};
  for (const [path, reason] of Object.entries(fields)) {
    for (const field of Object.keys(map) as F[]) {
      const owns = map[field].some((prefix) => path === prefix || path.startsWith(`${prefix}.`));
      if (owns && issues[field] === undefined) issues[field] = issueOf(reason);
    }
  }
  return issues;
}

/** Runs of white space as one space, trimmed: what the API does before it measures a line. */
export function cleanLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * A whole number typed by a person: `12.500`, `12 500`, `$12.500` and `12500` are the same.
 * Null for empty, decimals (`12,5`), signs, misplaced separators (`1.25`) or anything else.
 */
export function parseWhole(value: string): number | null {
  const text = value.trim().replace(/^\$\s*/, "");
  let digits: string;
  if (/^\d{1,12}$/.test(text)) digits = text;
  else if (/^\d{1,3}([.  ]\d{3}){1,3}$/.test(text)) digits = text.replace(/[.  ]/g, "");
  else return null;
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : null;
}
