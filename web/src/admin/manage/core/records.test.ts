import { describe, expect, it } from "vitest";

import { AUDIT_ACTIONS, MEMBER_LIST_SORTS, REDEMPTION_VOID_REASONS, REVERSAL_REASONS, type AuditRow, type CampaignView, type RewardValueRow } from "@/src/contract/api";

import { manage } from "../../../staff/i18n/admin-manage";

import { activeFilterCount, appendRows, auditQuery, detailKey, detailPairs, EMPTY_AUDIT_FILTERS, groupedActions, plainWords, type DetailLabels } from "./audit";
import { campaignRates, checkCampaign, draftFromCampaign, EMPTY_CAMPAIGN_DRAFT, nextStatuses, sortCampaigns } from "./campaigns";
import { checkReward, draftFromReward, pesosPerCereza, sortRewards } from "./rewards";

const labels: DetailLabels = manage.audit.details;

describe("rewards", () => {
  const row = (over: Partial<RewardValueRow> = {}): RewardValueRow => ({
    rewardId: "cappuccino",
    points: 300,
    menuPriceCop: 12500,
    costCop: null,
    provisional: true,
    updatedAt: "2026-11-30T15:00:00.000Z",
    updatedBy: null,
    ...over,
  });

  it("checks price, optional cost and a reason of five letters or more", () => {
    expect(checkReward({ ...draftFromReward(row()), reason: "Precio de carta confirmado" })).toEqual({
      ok: true,
      value: { menuPriceCop: 12500, costCop: null, reason: "Precio de carta confirmado" },
    });
    expect(checkReward({ menuPriceCop: "12.500", costCop: "3.200", reason: "Costo de finanzas" })).toEqual({
      ok: true,
      value: { menuPriceCop: 12500, costCop: 3200, reason: "Costo de finanzas" },
    });
    expect(checkReward({ menuPriceCop: "", costCop: "abc", reason: "ok" })).toEqual({ ok: false, issues: { menuPriceCop: "required", costCop: "invalid", reason: "invalid" } });
  });

  it("orders rewards as the program does and prices a cereza", () => {
    expect(sortRewards([row({ rewardId: "bagPaz" }), row({ rewardId: "invite" }), row()]).map((r) => r.rewardId)).toEqual(["cappuccino", "invite", "bagPaz"]);
    expect(pesosPerCereza(row({ rewardId: "invite", points: 150 }))).toBeCloseTo(83.33, 1);
  });
});

describe("audit", () => {
  it("builds the query: a member by id, days in Bogotá, nothing typed in the URL", () => {
    const result = auditQuery({ action: "flag.updated", actorId: "a", memberId: " 33333333-3333-4333-8333-333333333333 ", from: "2026-11-01", to: "2026-11-30" });
    expect(result).toEqual({
      ok: true,
      value: {
        limit: 50,
        action: "flag.updated",
        actorId: "a",
        targetType: "member",
        targetId: "33333333-3333-4333-8333-333333333333",
        from: "2026-11-01T05:00:00.000Z",
        to: "2026-12-01T04:59:59.999Z",
      },
    });
    expect(auditQuery(EMPTY_AUDIT_FILTERS, "c1")).toEqual({ ok: true, value: { limit: 50, cursor: "c1" } });
  });

  it("refuses a member that is not an id and dates the wrong way round", () => {
    expect(auditQuery({ ...EMPTY_AUDIT_FILTERS, memberId: "1020345678", from: "2026-11-30", to: "2026-11-01" })).toEqual({
      ok: false,
      issues: { memberId: "invalid", to: "out_of_range" },
    });
  });

  it("counts filters, groups every action once and keeps details short", () => {
    expect(activeFilterCount({ ...EMPTY_AUDIT_FILTERS, action: "staff.created", from: "2026-11-01" })).toBe(2);
    const all = groupedActions().flatMap((group) => group.actions);
    expect(all.length).toBe(AUDIT_ACTIONS.length);
    expect(new Set(all).size).toBe(AUDIT_ACTIONS.length);
    expect(detailPairs({ key: "redeem", enabled: false, memberIds: ["33333333-3333-4333-8333-333333333333", "b"], nested: { x: 1 }, note: null, optional: [] }, labels)).toEqual([
      ["Interruptor", "canjear"],
      ["Encendido", "no"],
      ["Clientes", "33333333, b"],
    ]);
  });

  it("reads every detail in the panel's words: no raw code and no English key", () => {
    expect(
      detailPairs(
        { reason: "wrong_reward", sort: "last_purchase_desc", reasonCode: "wrong_amount", hasNote: true, changed: ["role", "storeIds"], sessionsClosed: 2 },
        labels,
      ),
    ).toEqual([
      ["Motivo", "era otro premio"],
      ["Orden", "última compra"],
      ["Motivo", "el valor estaba mal"],
      ["Con nota", "sí"],
      ["Cambió", "Rol, Sedes"],
      ["Sesiones cerradas", "2"],
    ]);
    // a key or a code nobody named yet is spelled out, never shown as snake_case or camelCase
    const unknown = detailPairs({ someNewThing: "brand_new_code", other_key: "free text stays" }, labels);
    expect(unknown).toEqual([
      ["Some new thing", "brand new code"],
      ["Other key", "free text stays"],
    ]);
    expect(plainWords("last_purchase_desc")).toBe("last purchase desc");
    // a range or a change reads in order, whatever order the database kept the keys in
    expect(detailPairs({ to: "2026-11-30", from: "2026-11-01", results: 3 }, labels)).toEqual([
      ["Fechas", "2026-11-01 → 2026-11-30"],
      ["Resultados", "3"],
    ]);
    expect(detailPairs({ to: "suspended", from: "active", reason: "Pedido del cliente" }, labels)).toEqual([
      ["Cambio", "activa → en pausa"],
      ["Motivo", "Pedido del cliente"],
    ]);
    expect(detailKey("memberId", labels)).toBe("Cliente");
    // every code a void or reversal can carry has a Spanish word
    for (const code of [...REDEMPTION_VOID_REASONS, ...REVERSAL_REASONS, ...MEMBER_LIST_SORTS]) expect(labels.values[code]).toBeTruthy();
    // an instant goes through the injected formatter; a long list is a count
    expect(detailPairs({ expiresAt: "2026-11-30T15:00:00.000Z", filters: ["a", "b", "c", "d", "e"] }, { ...labels, when: () => "30 nov · 10:00" })).toEqual([
      ["Vence", "30 nov · 10:00"],
      ["Filtros", "5 elementos"],
    ]);
  });

  it("appends a page without repeating rows", () => {
    const row = (id: string) => ({ id }) as AuditRow;
    expect(appendRows([row("3"), row("2")], [row("2"), row("1")]).map((r) => r.id)).toEqual(["3", "2", "1"]);
  });
});

describe("campaigns", () => {
  const filled = { ...EMPTY_CAMPAIGN_DRAFT, name: "Cata de diciembre", title: " Cata  abierta ", body: "Sábado en Zona G.\n\n\n\nTrae a alguien.", ctaRoute: "/menu" };

  it("builds the input: clean text, an empty audience is everyone, dates in Bogotá", () => {
    const result = checkCampaign({ ...filled, tiers: ["negra", "cafe"], startsAt: "2026-12-05T08:00", endsAt: "2026-12-06T20:00" });
    expect(result).toEqual({
      ok: true,
      value: {
        name: "Cata de diciembre",
        surface: "home_card",
        content: { es: { title: "Cata abierta", body: "Sábado en Zona G.\n\nTrae a alguien." } },
        ctaRoute: "/menu",
        imageKey: "coffee.jpg",
        audience: { tiers: ["cafe", "negra"] },
        startsAt: "2026-12-05T13:00:00.000Z",
        endsAt: "2026-12-07T01:00:00.000Z",
        maxImpressionsPerMember: 1,
        priority: 0,
        excludesControl: true,
      },
    });
  });

  it("refuses what the API would", () => {
    const result = checkCampaign({ ...EMPTY_CAMPAIGN_DRAFT, title: "x".repeat(81), maxImpressions: "21", priority: "500", ctaRoute: "//evil", startsAt: "2026-12-05T08:00", endsAt: "2026-12-05T08:00" });
    expect(result).toEqual({
      ok: false,
      issues: { name: "required", title: "too_long", body: "required", ctaRoute: "invalid", endsAt: "out_of_range", maxImpressions: "out_of_range", priority: "out_of_range" },
    });
  });

  it("goes round trip through a stored campaign, keeping an English version", () => {
    const stored = checkCampaign(filled);
    if (!stored.ok) throw new Error("expected a valid campaign");
    const view: CampaignView = {
      ...stored.value,
      content: { ...stored.value.content, en: { title: "Open cupping", body: "Saturday." } },
      ctaRoute: stored.value.ctaRoute ?? null,
      imageKey: stored.value.imageKey ?? null,
      startsAt: null,
      endsAt: null,
      priority: 0,
      excludesControl: true,
      id: "c",
      status: "draft",
      createdAt: "2026-11-30T15:00:00.000Z",
      updatedAt: "2026-11-30T15:00:00.000Z",
      createdBy: null,
      stats: { membersShown: 0, shown: 0, tapped: 0, dismissed: 0 },
    };
    const again = checkCampaign(draftFromCampaign(view));
    expect(again.ok && again.value.content.en).toEqual({ title: "Open cupping", body: "Saturday." });
    expect(again.ok && again.value.content.es).toEqual(stored.value.content.es);
  });

  it("knows the transitions, the rates and the order of the list", () => {
    expect(nextStatuses("draft")).toEqual(["active", "ended"]);
    expect(nextStatuses("ended")).toEqual([]);
    expect(campaignRates({ membersShown: 0, shown: 0, tapped: 0, dismissed: 0 })).toEqual({ tapped: null, dismissed: null });
    expect(campaignRates({ membersShown: 8, shown: 10, tapped: 3, dismissed: 5 })).toEqual({ tapped: 0.3, dismissed: 0.5 });
    const c = (id: string, status: CampaignView["status"], updatedAt: string) => ({ id, status, updatedAt }) as CampaignView;
    expect(sortCampaigns([c("e", "ended", "3"), c("d", "draft", "2"), c("a", "active", "1"), c("p", "paused", "4"), c("a2", "active", "5")]).map((x) => x.id)).toEqual(["a2", "a", "p", "d", "e"]);
  });
});
