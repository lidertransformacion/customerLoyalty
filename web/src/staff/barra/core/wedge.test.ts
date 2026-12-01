import { describe, expect, it } from "vitest";

import {
  EMPTY_TRACE,
  EMPTY_WEDGE,
  feedWedge,
  inputOfKeys,
  SCANNER_GAP_MS,
  scanInputOf,
  traceKey,
  WEDGE_GAP_MS,
  type KeyTrace,
  type Wedge,
} from "./wedge";

const TOKEN = `LBT1.${"B".repeat(30)}${"2".repeat(30)}`;

function type(text: string, start = 1000, gap = 5, wedge: Wedge = EMPTY_WEDGE) {
  let state = wedge;
  const codes: string[] = [];
  const inputs: string[] = [];
  let now = start;
  for (const key of text) {
    const out = feedWedge(state, key, now);
    state = out.wedge;
    if (out.code) {
      codes.push(out.code);
      inputs.push(out.input ?? "");
    }
    now += gap;
  }
  return { state, codes, inputs, now };
}

describe("the USB scanner without a field", () => {
  it("reads a fast burst that is a whole code", () => {
    expect(type(TOKEN).codes).toEqual([TOKEN]);
  });

  it("drops slow typing: a person is not a scanner", () => {
    expect(type(TOKEN, 1000, WEDGE_GAP_MS + 1).codes).toEqual([]);
  });

  it("drops anything that does not start like a code", () => {
    expect(type("hola mundo").state.buffer).toBe("");
    expect(type(`x${TOKEN}`).codes).toEqual([TOKEN]);
  });

  it("reads the card code of a Wallet pass too", () => {
    const card = `BRJ1.${"C".repeat(16)}.12.${"4".repeat(16)}`;
    expect(type(card).codes).toEqual([card]);
    expect(type(`zz${card}`).codes).toEqual([card]);
  });

  it("an Enter after part of a code posts nothing", () => {
    const partial = type("LBT1.ABC");
    expect(feedWedge(partial.state, "Enter", partial.now).code).toBeNull();
  });

  it("tells a scanner's even burst from a fast hand", () => {
    expect(type(TOKEN, 1000, 8).inputs).toEqual(["scanner"]);
    expect(type(TOKEN, 1000, SCANNER_GAP_MS).inputs).toEqual(["scanner"]);
    // inside the wedge's window, but slower than any reader
    expect(type(TOKEN, 1000, SCANNER_GAP_MS + 20).inputs).toEqual(["keyboard"]);
  });

  it("one slow key inside the burst makes it a person's", () => {
    const head = type(TOKEN.slice(0, 20), 1000, 6);
    const tail = type(TOKEN.slice(20), head.now + 60, 6, head.state);
    expect(tail.inputs).toEqual(["keyboard"]);
  });

  it("the Enter that ends a burst says who typed it", () => {
    const almost = type(TOKEN.slice(0, -1), 1000, 6);
    // the last key completes the pattern by itself; an Enter after a whole buffer does the same
    const out = feedWedge(almost.state, TOKEN.slice(-1), almost.now);
    expect(out).toMatchObject({ code: TOKEN, input: "scanner" });
  });
});

describe("the same question in a field", () => {
  function trace(count: number, gap: number, start = 0): KeyTrace {
    let value = EMPTY_TRACE;
    for (let index = 0; index < count; index += 1) value = traceKey(value, start + index * gap);
    return value;
  }

  it("a whole code in one fast burst is a scanner", () => {
    expect(inputOfKeys(trace(TOKEN.length, 7), TOKEN.length)).toBe("scanner");
  });

  it("hand typing, a paste or half a burst is a person", () => {
    expect(inputOfKeys(trace(TOKEN.length, 120), TOKEN.length)).toBe("keyboard");
    expect(inputOfKeys(EMPTY_TRACE, TOKEN.length)).toBe("keyboard");
    expect(inputOfKeys(trace(10, 7), TOKEN.length)).toBe("keyboard");
  });

  it("only the last keys count: what was typed before the scan does not", () => {
    const before = trace(30, 200);
    let value = before;
    const start = 30 * 200 + 5000;
    for (let index = 0; index < TOKEN.length; index += 1) value = traceKey(value, start + index * 6);
    expect(inputOfKeys(value, TOKEN.length)).toBe("scanner");
  });

  it("goes to the contract as camera for a reader and keyboard for a hand", () => {
    expect(scanInputOf("scanner")).toBe("camera");
    expect(scanInputOf("keyboard")).toBe("keyboard");
  });
});
