import { describe, expect, it } from "vitest";

import { AI_REASON_MAX_LENGTH } from "@/src/data/rules";
import { TASTE_ITEM_NAMES, TASTE_ITEMS, tasteLineOf } from "@/src/data/taste";

import { FALLBACK_BETA } from "./claude";
import { CATALOGUE_TEXT, parseProfile, profileBatchRequest, profileRequest, signalsEmpty, signalsHash, summariseSignals, type SignalRows } from "./profile";

const now = new Date("2026-11-30T15:00:00Z");

function rows(over: Partial<SignalRows> = {}): SignalRows {
  return {
    memberCreatedAt: new Date("2026-08-01T12:00:00Z"),
    orderLines: [
      // 8 a.m. in Bogotá
      { orderId: "o1", itemId: "co-latte-12-oz", quantity: 2, at: new Date("2026-11-20T13:00:00Z"), storeId: "calle-93" },
      { orderId: "o1", itemId: "co-croissant-almendra", quantity: 1, at: new Date("2026-11-20T13:00:00Z"), storeId: "calle-93" },
      { orderId: "o2", itemId: "co-latte", quantity: 1, at: new Date("2026-11-25T13:30:00Z"), storeId: "calle-93" },
      { orderId: "o2", itemId: "co-something-not-in-the-engine", quantity: 1, at: new Date("2026-11-25T13:30:00Z"), storeId: "calle-93" },
    ],
    purchases: [{ at: new Date("2026-11-28T22:00:00Z"), storeId: "zona-g" }],
    events: [
      { type: "item_view", itemId: "co-flat-white-so", found: null, at: new Date("2026-11-27T13:00:00Z") },
      { type: "search", itemId: "co-filtrado-paz-2-tazas", found: true, at: new Date("2026-11-27T13:00:00Z") },
      { type: "search", itemId: null, found: false, at: new Date("2026-11-27T13:01:00Z") },
      { type: "add_to_order", itemId: "co-latte-12-oz", found: null, at: new Date("2026-11-27T13:02:00Z") },
    ],
    answers: [
      { question: "drink", answer: "with_milk" },
      { question: "milk", answer: "oat" },
    ],
    ratings: [{ rating: 2, topics: ["temperatura", "nope"], at: new Date("2026-11-26T14:00:00Z") }],
    ...over,
  };
}

describe("summariseSignals: a pseudonymous summary by line of the menu", () => {
  it("counts by line (sizes folded), visits by part of the day and store, searches by first result", () => {
    const signals = summariseSignals(rows(), now);
    expect(signals.ordered).toEqual([
      { id: "co-latte", n: 3 },
      { id: "co-croissant-almendra", n: 1 },
    ]);
    expect(signals.otherItems).toBe(1);
    expect(signals.visits).toEqual({ purchases: 1, orders: 2, lastVisitDaysAgo: 1 });
    expect(signals.timeOfDay).toEqual({ morning: 2, midday: 0, afternoon: 1, evening: 0 });
    expect(signals.stores).toEqual([
      { id: "calle-93", n: 2 },
      { id: "zona-g", n: 1 },
    ]);
    expect(signals.searchResults).toEqual([{ id: "co-filtrado-paz-1-taza", n: 1 }]);
    expect(signals.searchesWithoutResults).toBe(1);
    expect(signals.viewed).toEqual([{ id: "co-flat-white-so", n: 1 }]);
    expect(signals.quiz).toEqual({ drink: ["with_milk"], milk: ["oat"] });
    expect(signals.ratings).toEqual({ count: 1, average: 2, topics: { temperatura: 1 } });
    expect(signals.monthsAsMember).toBe(4);
  });

  it("holds no id, name, note or free text: only line ids, store ids, counts and quiz keys", () => {
    const text = JSON.stringify(summariseSignals(rows(), now));
    expect(text).not.toMatch(/o1|o2|something-not-in-the-engine|Laura|avena|@/);
  });

  it("the hash moves with what was done, not with the passing of days", () => {
    const a = signalsHash(summariseSignals(rows(), now));
    expect(signalsHash(summariseSignals(rows(), new Date(now.getTime() + 40 * 86_400_000)))).toBe(a);
    expect(signalsHash(summariseSignals(rows({ purchases: [] }), now))).not.toBe(a);
  });

  it("knows when there is nothing to go on", () => {
    expect(signalsEmpty(summariseSignals(rows({ orderLines: [], purchases: [], events: [], answers: [], ratings: [] }), now))).toBe(true);
    expect(signalsEmpty(summariseSignals(rows(), now))).toBe(false);
  });
});

describe("parseProfile: only the catalogue, lengths enforced, nothing about money", () => {
  const base = {
    picks: [
      { itemId: "co-latte", reason: "Tu clásico de las mañanas" },
      { itemId: "co-flat-white-so", reason: "Si te gusta el Latte, prueba este origen" },
      { itemId: "co-croissant-almendra", reason: "Para acompañar tu café" },
    ],
    summary: "Prefiere bebidas con leche de avena en la mañana.",
    segments: ["morning_regular", "milk_drinks"],
  };

  it("accepts a well formed answer", () => {
    expect(parseProfile(JSON.stringify(base))).toEqual({
      picks: [
        { itemId: "co-latte", note: "Tu clásico de las mañanas" },
        { itemId: "co-flat-white-so", note: "Si te gusta el Latte, prueba este origen" },
        { itemId: "co-croissant-almendra", note: "Para acompañar tu café" },
      ],
      summary: "Prefiere bebidas con leche de avena en la mañana.",
      segments: ["morning_regular", "milk_drinks"],
    });
  });

  it("drops unknown ids and repeats, unknown segments, and keeps at most eight", () => {
    const many = TASTE_ITEMS.slice(0, 12).map((item) => ({ itemId: item.id, reason: "Para ti" }));
    const parsed = parseProfile(JSON.stringify({ ...base, picks: [{ itemId: "co-unicorn-latte", reason: "x" }, many[0], many[0], ...many], segments: ["vip", "explorer", "explorer"] }));
    expect(parsed!.picks.map((pick) => pick.itemId)).toEqual(many.slice(0, 8).map((pick) => pick.itemId));
    expect(parsed!.segments).toEqual(["explorer"]);
  });

  it("cuts a long reason to the limit at a word", () => {
    const long = "Una razón larguísima que no cabe sobre la foto del producto porque sigue y sigue";
    const parsed = parseProfile(JSON.stringify({ ...base, picks: [{ ...base.picks[0], reason: long }, ...base.picks.slice(1)] }));
    expect(parsed!.picks[0]!.note.length).toBeLessThanOrEqual(AI_REASON_MAX_LENGTH);
    expect(parsed!.picks[0]!.note.endsWith("…")).toBe(true);
  });

  it("drops a pick whose reason talks prices or promises", () => {
    const parsed = parseProfile(
      JSON.stringify({
        ...base,
        picks: [...base.picks, { itemId: "co-espresso", reason: "Hoy con 20% de descuento" }, { itemId: "co-americano", reason: "Solo $9.000" }, { itemId: "co-mocaccino", reason: "Suma cerezas extra" }],
      }),
    );
    expect(parsed!.picks.map((pick) => pick.itemId)).toEqual(["co-latte", "co-flat-white-so", "co-croissant-almendra"]);
  });

  it("is null when too few picks survive, or the answer is not this JSON", () => {
    expect(parseProfile(JSON.stringify({ ...base, picks: base.picks.slice(0, 2) }))).toBeNull();
    expect(parseProfile("{")).toBeNull();
    expect(parseProfile(JSON.stringify({ picks: [] }))).toBeNull();
    expect(parseProfile(JSON.stringify({ ...base, summary: "" }))).toBeNull();
  });
});

describe("the requests", () => {
  const signals = summariseSignals(rows(), now);

  it("a direct call: Opus 5.5, effort medium, structured output, fallback opted in, the catalogue cached", () => {
    const request = profileRequest(signals);
    expect(request.model).toBe("claude-opus-5-5");
    expect(request.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema" } });
    expect(request.fallbacks).toBe("default");
    expect(request.betas).toEqual([FALLBACK_BETA]);
    const system = request.system as { text: string; cache_control?: unknown }[];
    expect(system.at(-1)).toEqual({ type: "text", text: CATALOGUE_TEXT, cache_control: { type: "ephemeral" } });
    expect(request).not.toHaveProperty("thinking");
  });

  it("a batch request: no fallbacks (the Batches API rejects them), the member id only as custom_id", () => {
    const request = profileBatchRequest("7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e", signals);
    expect(request.custom_id).toBe("7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e");
    expect(request.params).not.toHaveProperty("fallbacks");
    expect(request.params).not.toHaveProperty("betas");
    expect(JSON.stringify(request.params)).not.toContain("7b0d8c3e");
  });

  it("the catalogue names every line the engine knows, in one fixed order", () => {
    for (const item of TASTE_ITEMS) expect(CATALOGUE_TEXT).toContain(`${item.id} | ${TASTE_ITEM_NAMES[item.id]}`);
    expect(Object.keys(TASTE_ITEM_NAMES)).toHaveLength(TASTE_ITEMS.length);
  });
});

describe("tasteLineOf", () => {
  it("folds sizes and blends into the line the engine knows", () => {
    expect(tasteLineOf("co-latte")).toBe("co-latte");
    expect(tasteLineOf("co-latte-12-oz")).toBe("co-latte");
    expect(tasteLineOf("co-filtrado-paz-2-tazas")).toBe("co-filtrado-paz-1-taza");
    expect(tasteLineOf("co-croissant-chocolate")).toBeNull();
    expect(tasteLineOf("x")).toBeNull();
  });
});
