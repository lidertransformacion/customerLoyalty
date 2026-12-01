import type { SetTierConfigRequest, TierConfigView, TierPerkInput } from "@/src/contract/api";
import { TIER_NOTE_MAX, TIERS, checkTierRules, type Tier, type TierRulesIssue } from "@/src/data/rules";

/**
 * Gestión → Tarjetas: the rules of the cards as the admin edits them. Numbers are typed as people
 * write them («1.500.000», «1,10»); this turns the form into `PUT /admin/tiers` and says, field by
 * field, what the server would refuse (the same `checkTierRules` the server runs). Pure.
 */

export type TierLevelDraft = {
  tier: Tier;
  minVisits: string;
  minSpendCop: string;
  minStores: string;
  /** «1,10». */
  multiplier: string;
  perks: TierPerkInput[];
};

export type TierDraft = {
  windowDays: string;
  graceDays: string;
  levels: TierLevelDraft[];
  note: string;
  proposal: boolean;
};

/** Issues keyed by the server's paths (`levels.oro.minVisits`, `levels.plata.perks.2.title`, `note`…). */
export type TierIssues = Record<string, TierRulesIssue["issue"] | "too_short">;

const thousands = (value: number) => Math.round(value).toLocaleString("es-CO");

export function multiplierText(permille: number): string {
  return (permille / 1000).toFixed(2).replace(".", ",");
}

/** «1,10», «1.1», «×1,25» → permille; null when it is not a number. */
export function parseMultiplier(text: string): number | null {
  const clean = text.trim().replace(/^[x×]/i, "").replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(clean)) return null;
  return Math.round(Number(clean) * 1000);
}

/** «1.500.000», «$ 600 000», «600000» → pesos; null when it is not a whole number. */
export function parsePesos(text: string): number | null {
  const clean = text.trim().replace(/^\$\s*/, "").replace(/[.\s]/g, "");
  return /^\d{1,12}$/.test(clean) ? Number(clean) : null;
}

function parseCount(text: string): number | null {
  const clean = text.trim();
  return /^\d{1,4}$/.test(clean) ? Number(clean) : null;
}

export function draftFromConfig(view: TierConfigView): TierDraft {
  return {
    windowDays: String(view.windowDays),
    graceDays: String(view.graceDays),
    levels: TIERS.map((tier) => {
      const level = view.levels.find((item) => item.tier === tier);
      return {
        tier,
        minVisits: String(level?.minVisits ?? 0),
        minSpendCop: thousands(level?.minSpendCop ?? 0),
        minStores: String(level?.minStores ?? 0),
        multiplier: multiplierText(level?.multiplierPermille ?? 1000),
        perks: (level?.perks ?? []).map((perk) => ({ ...perk })),
      };
    }),
    note: "",
    proposal: view.proposal,
  };
}

export type TierChecked = { ok: true; value: SetTierConfigRequest } | { ok: false; issues: TierIssues };

export function checkTierDraft(draft: TierDraft): TierChecked {
  const issues: TierIssues = {};
  const number = (path: string, value: number | null): number => {
    if (value === null) issues[path] = "invalid";
    return value ?? 0;
  };
  const windowDays = number("windowDays", parseCount(draft.windowDays));
  const graceDays = number("graceDays", parseCount(draft.graceDays));
  const levels = draft.levels.map((level) => ({
    tier: level.tier,
    minVisits: number(`levels.${level.tier}.minVisits`, parseCount(level.minVisits)),
    minSpendCop: number(`levels.${level.tier}.minSpendCop`, parsePesos(level.minSpendCop)),
    minStores: number(`levels.${level.tier}.minStores`, parseCount(level.minStores)),
    multiplierPermille: number(`levels.${level.tier}.multiplierPermille`, parseMultiplier(level.multiplier)),
    perks: level.perks.map((perk) => ({ icon: perk.icon, title: perk.title.replace(/\s+/g, " ").trim(), body: perk.body.replace(/\s+/g, " ").trim(), secret: perk.secret })),
  }));
  for (const issue of checkTierRules({ windowDays, graceDays, levels })) {
    if (issues[issue.path] === undefined) issues[issue.path] = issue.issue;
  }
  const note = draft.note.replace(/\s+/g, " ").trim();
  if (!note) issues.note = "required";
  else if (note.length < 3) issues.note = "too_short";
  else if (note.length > TIER_NOTE_MAX) issues.note = "too_long";
  if (Object.keys(issues).length > 0) return { ok: false, issues };
  return { ok: true, value: { windowDays, graceDays, levels, note, proposal: draft.proposal } };
}

/** The server's `fields`, kept as they are: the screen shows them on the matching field. */
export function tierIssuesFromServer(fields: Readonly<Record<string, string>> | undefined): TierIssues {
  const issues: TierIssues = {};
  for (const [path, reason] of Object.entries(fields ?? {})) issues[path] = (["out_of_range", "not_increasing", "too_long", "required", "too_short"].includes(reason) ? reason : "invalid") as TierIssues[string];
  return issues;
}
