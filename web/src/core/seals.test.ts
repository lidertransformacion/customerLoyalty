import { describe, expect, it } from "vitest";

import { completedNow, sealCollection } from "./seals";

describe("sealCollection: the stamps ten at a time", () => {
  it("fills the first collection, then starts the next one at eleven", () => {
    expect(sealCollection(0)).toEqual({ collection: 1, filled: 0, complete: false });
    expect(sealCollection(3)).toEqual({ collection: 1, filled: 3, complete: false });
    expect(sealCollection(10)).toEqual({ collection: 1, filled: 10, complete: true });
    expect(sealCollection(11)).toEqual({ collection: 2, filled: 1, complete: false });
    expect(sealCollection(20)).toEqual({ collection: 2, filled: 10, complete: true });
    expect(sealCollection(27)).toEqual({ collection: 3, filled: 7, complete: false });
  });

  it("never draws a broken row from a strange number", () => {
    expect(sealCollection(-2)).toEqual({ collection: 1, filled: 0, complete: false });
    expect(sealCollection(Number.NaN)).toEqual({ collection: 1, filled: 0, complete: false });
    expect(sealCollection(4.7)).toEqual({ collection: 1, filled: 4, complete: false });
  });

  it("celebrates only the stamp that closes a collection", () => {
    expect(completedNow(9, 10)).toBe(true);
    expect(completedNow(8, 10)).toBe(true);
    expect(completedNow(10, 10)).toBe(false);
    expect(completedNow(10, 11)).toBe(false);
    expect(completedNow(11, 10)).toBe(false);
  });
});
