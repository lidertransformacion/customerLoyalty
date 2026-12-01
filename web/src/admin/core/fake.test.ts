import { describe, expect, it } from "vitest";

import type { AdminMemberListResponse, OverviewTotals, Ratio } from "@/src/contract/api";

import { createApi } from "../../core/api";
import { fakeAnswer, fakeComposition, fakeLoyalty, fakeMemberList, fakeOverview, fakePoints } from "./fake";

/**
 * The fake keeps the contract's own promises (design D 4.4), so screens built against it meet
 * the same shapes the real API will send.
 */

const OPTS = { today: "2026-11-30" } as const;
const RANGE = { from: "2026-11-01", to: "2026-11-30" } as const;
const ADDITIVE: (keyof OverviewTotals)[] = ["signups", "purchases", "purchaseAmountCop", "cerezasIssued", "cerezasRedeemed", "redemptions", "redemptionValueCop", "reversals", "voids"];

function ratiosIn(value: unknown, out: Ratio[] = []): Ratio[] {
  if (Array.isArray(value)) value.forEach((v) => ratiosIn(v, out));
  else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if ("numerator" in o && "denominator" in o && "sufficient" in o) out.push(o as unknown as Ratio);
    else Object.values(o).forEach((v) => ratiosIn(v, out));
  }
  return out;
}

describe("the fake analytics", () => {
  for (const scenario of ["mature", "early"] as const) {
    it(`adds up by day and by store (${scenario})`, () => {
      const o = fakeOverview({ ...OPTS, scenario }, RANGE);
      expect(o.byDay).toHaveLength(30);
      for (const field of ADDITIVE) {
        const byDay = o.byDay.reduce((sum, d) => sum + (d[field] ?? 0), 0);
        const byStore = o.byStore.reduce((sum, s) => sum + (s[field] ?? 0), 0);
        expect(byDay).toBe(o.totals[field]);
        expect(byStore).toBe(o.totals[field]);
      }
    });

    it(`sends only nested ratios, and no value while insufficient (${scenario})`, () => {
      const answers = [
        fakeOverview({ ...OPTS, scenario }, RANGE),
        fakeOverview({ ...OPTS, scenario }, { ...RANGE, storeId: "zona-g" }),
        fakeLoyalty({ ...OPTS, scenario }, { to: RANGE.to }),
        fakePoints({ ...OPTS, scenario }, RANGE),
        fakePoints({ ...OPTS, scenario }, { ...RANGE, storeId: "zona-g" }),
      ];
      const ratios = answers.flatMap((a) => ratiosIn(a));
      expect(ratios.length).toBeGreaterThan(5);
      for (const r of ratios) {
        expect(r.numerator).toBeLessThanOrEqual(r.denominator);
        if (!r.sufficient) expect(r.value).toBeNull();
        else expect(r.value).toBeGreaterThanOrEqual(0);
      }
    });
  }

  it("answers programme_wide_only for the two cumulative rates when a store is chosen", () => {
    const p = fakePoints(OPTS, { ...RANGE, storeId: "zona-g" });
    expect(p.redemptionRate.reason).toBe("programme_wide_only");
    expect(p.redeemerRate.reason).toBe("programme_wide_only");
  });

  it("has no previous period before the programme started", () => {
    expect(fakeOverview({ ...OPTS, scenario: "early" }, RANGE).previous).toBeNull();
    expect(fakeOverview(OPTS, RANGE).previous).not.toBeNull();
  });

  it("never shows a demographic group of 1 to 4", () => {
    for (const scenario of ["mature", "early"] as const) {
      const d = fakeComposition({ ...OPTS, scenario }, { to: RANGE.to }).demographics;
      for (const b of [d.gender, d.age]) {
        for (const c of b.cells) expect(c.count === 0 || c.count >= 5).toBe(true);
        if (b.sufficient) expect(b.cells.reduce((s, c) => s + c.count, 0)).toBe(b.of);
      }
    }
  });
});

describe("the fake member list", () => {
  it("pages to the end with a cursor tied to its sort", () => {
    const first = fakeMemberList(OPTS, { sort: "cerezas_desc", limit: 200 }) as AdminMemberListResponse;
    expect(first.total).toBeGreaterThan(200);
    const ids = new Set(first.items.map((m) => m.id));
    let cursor = first.nextCursor;
    while (cursor) {
      const page = fakeMemberList(OPTS, { sort: "cerezas_desc", limit: 200, cursor }) as AdminMemberListResponse;
      expect(page.total).toBeNull();
      page.items.forEach((m) => ids.add(m.id));
      cursor = page.nextCursor;
    }
    expect(ids.size).toBe(first.total);
    expect(fakeMemberList(OPTS, { sort: "name_asc", cursor: "cerezas_desc:50" })).toEqual({ status: 400, code: "validation_failed" });
  });

  it("finds a name without accents and sends no contact value", () => {
    const page = fakeMemberList(OPTS, { filters: { q: "munoz" } }) as AdminMemberListResponse;
    expect(page.items.length).toBeGreaterThan(0);
    for (const m of page.items) {
      expect(m.name).toMatch(/Muñoz/);
      expect(JSON.stringify(m)).not.toMatch(/@/);
      expect(m).not.toHaveProperty("cedula");
    }
  });
});

describe("the fake behind the real client", () => {
  it("serves typed answers through createApi", async () => {
    const api = createApi({
      fetch: async (input, init) => {
        const answer = fakeAnswer(OPTS, init.method, input, init.body ? JSON.parse(init.body) : null) ?? { status: 404, body: { error: { code: "not_found", message: "not found" } } };
        return { status: answer.status, headers: { get: () => "application/json" }, text: async () => JSON.stringify(answer.body) };
      },
      clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} },
      newKey: () => "00000000-0000-4000-8000-000000000000",
      clientVersion: 0,
    });
    const overview = await api.call("admin.overview", { query: RANGE });
    expect(overview.ok).toBe(true);
    if (overview.ok) expect(overview.data.topUps.status).toBe("under_construction");
    const list = await api.call("admin.listMembers", { body: { filters: { cedula: "1", q: "x" } } });
    expect(list.ok).toBe(false);
    if (!list.ok) expect(list.error.code).toBe("validation_failed");
  });
});
