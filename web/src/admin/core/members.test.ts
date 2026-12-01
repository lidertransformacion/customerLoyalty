import { describe, expect, it } from "vitest";

import { activeFilterCount, classifySearch, columnOfSort, EMPTY_FILTERS, exportReasonValid, nextSort, parseMinCerezas, searchKind, toggleIn, toRequestFilters } from "./members";

describe("the search box", () => {
  it("reads digits, once dots, spaces and dashes are gone, as the exact cedula", () => {
    expect(classifySearch("1.020.456.789")).toEqual({ cedula: "1020456789" });
    expect(classifySearch(" 52 123 456 ")).toEqual({ cedula: "52123456" });
    expect(classifySearch("80-123-456")).toEqual({ cedula: "80123456" });
    expect(classifySearch("123")).toBeNull();
  });

  it("reads an @ as the exact email, lower case", () => {
    expect(classifySearch(" Laura@Correo.CO ")).toEqual({ email: "laura@correo.co" });
    expect(classifySearch("laura@")).toBeNull();
  });

  it("reads anything else as words of the name", () => {
    expect(classifySearch("gomez   lau")).toEqual({ q: "gomez lau" });
    expect(classifySearch("Ana-María")).toEqual({ q: "Ana-María" });
    expect(classifySearch("a")).toBeNull();
    expect(classifySearch("   ")).toBeNull();
    expect(classifySearch("laura 52")).toBeNull();
  });

  it("says how it will read the text", () => {
    expect(searchKind("")).toBe("none");
    expect(searchKind("a")).toBe("tooShort");
    expect(searchKind("52.123.456")).toBe("cedula");
    expect(searchKind("x@y.co")).toBe("email");
    expect(searchKind("laura")).toBe("name");
    expect(searchKind("laura 52")).toBe("mixed");
  });
});

describe("the filters", () => {
  it("leaves empty fields out of the request", () => {
    expect(toRequestFilters("", EMPTY_FILTERS)).toEqual({});
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
  });

  it("carries every filter that is on", () => {
    const state = {
      ...EMPTY_FILTERS,
      homeStoreId: "zona-g",
      verificationLevels: [1 as const],
      statuses: ["active" as const],
      activity: ["at_risk" as const, "dormant" as const],
      joinedFrom: "2026-11-30",
      joinedTo: "2026-11-01",
      hasContact: true,
      hasRedeemed: false,
      minCerezas: "1.000",
      includeTest: true,
    };
    expect(toRequestFilters("laura", state)).toEqual({
      q: "laura",
      homeStoreId: "zona-g",
      verificationLevels: [1],
      statuses: ["active"],
      activity: ["at_risk", "dormant"],
      joinedFrom: "2026-11-01",
      joinedTo: "2026-11-30",
      hasContact: true,
      hasRedeemed: false,
      minCerezas: 1000,
      includeTest: true,
    });
    expect(activeFilterCount(state)).toBe(9);
  });

  it("reads a minimum of cerezas", () => {
    expect(parseMinCerezas("300")).toBe(300);
    expect(parseMinCerezas("0")).toBeNull();
    expect(parseMinCerezas("abc")).toBeNull();
    expect(parseMinCerezas("")).toBeNull();
  });

  it("toggles a choice", () => {
    expect(toggleIn([1, 2], 2)).toEqual([1]);
    expect(toggleIn([1], 2)).toEqual([1, 2]);
  });
});

describe("sorting", () => {
  it("sorts by a column, and back to the default when pressed again", () => {
    expect(nextSort("created_desc", "cerezas")).toBe("cerezas_desc");
    expect(nextSort("cerezas_desc", "cerezas")).toBe("created_desc");
    expect(nextSort("created_desc", "joined")).toBe("created_asc");
    expect(nextSort("created_asc", "joined")).toBe("created_desc");
  });

  it("knows the column of a sort", () => {
    expect(columnOfSort("redeemed_desc")).toBe("redeemed");
    expect(columnOfSort("created_asc")).toBe("joined");
  });

  it("asks for a reason before an export", () => {
    expect(exportReasonValid("   ")).toBe(false);
    expect(exportReasonValid("Campaña de diciembre")).toBe(true);
  });
});
