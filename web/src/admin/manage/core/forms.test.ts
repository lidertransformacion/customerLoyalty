import { describe, expect, it } from "vitest";

import { bogotaParts, dateKeyOf, dayEndIso, dayStartIso, isDateKey, localDateTimeIso, localDateTimeOf } from "./dates";
import { cleanLine, issueOf, issuesFromServer, parseWhole } from "./forms";

describe("dates in Bogotá", () => {
  it("knows a real day from a made-up one", () => {
    expect(isDateKey("2026-02-28")).toBe(true);
    expect(isDateKey("2026-02-30")).toBe(false);
    expect(isDateKey("2026-2-3")).toBe(false);
  });

  it("starts and ends a day on the Bogotá clock", () => {
    expect(dayStartIso("2026-12-01")).toBe("2026-12-01T05:00:00.000Z");
    expect(dayEndIso("2026-12-01")).toBe("2026-12-02T04:59:59.999Z");
    expect(dayEndIso("nope")).toBeNull();
  });

  it("reads an hour typed in Bogotá and back", () => {
    expect(localDateTimeIso("2026-12-01T09:30")).toBe("2026-12-01T14:30:00.000Z");
    expect(localDateTimeIso("2026-12-01T24:00")).toBeNull();
    expect(localDateTimeOf("2026-12-01T14:30:00.000Z")).toBe("2026-12-01T09:30");
  });

  it("an instant after 19:00 Bogotá is still that Bogotá day", () => {
    expect(bogotaParts("2026-12-01T04:30:00.000Z")).toEqual({ dateKey: "2026-11-30", time: "23:30" });
    expect(dateKeyOf(null)).toBe("");
  });
});

describe("forms", () => {
  it("parses whole pesos the way people type them", () => {
    expect(parseWhole("12.500")).toBe(12500);
    expect(parseWhole("$ 12.500")).toBe(12500);
    expect(parseWhole("12500")).toBe(12500);
    expect(parseWhole("1.250.000")).toBe(1250000);
    expect(parseWhole("12,5")).toBeNull();
    expect(parseWhole("1.25")).toBeNull();
    expect(parseWhole("-3")).toBeNull();
    expect(parseWhole("")).toBeNull();
  });

  it("cleans a line", () => {
    expect(cleanLine("  a \n b  ")).toBe("a b");
  });

  it("puts the API's reasons on the form's fields, by exact path or prefix", () => {
    expect(issueOf("too_short")).toBe("invalid");
    expect(issueOf("unknown")).toBe("invalid");
    const map = { title: ["content.es.title"], audience: ["audience"], name: ["name"] } as const;
    expect(issuesFromServer({ "content.es.title": "required", "audience.levels": "too_small", other: "invalid" }, map)).toEqual({
      title: "required",
      audience: "out_of_range",
    });
  });
});
