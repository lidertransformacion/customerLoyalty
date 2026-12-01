import type { HomeNews, RedemptionNews } from "@/src/contract/api";
import { describe, expect, it } from "vitest";

import { en } from "../i18n/en";
import { copy } from "@/src/i18n/strings";

import { clockTime } from "./account";
import { counterReceipts, receiptKey, receiptText, sameDay, type CounterReceipt } from "./counter-news";

// 3:42 p. m. in Bogotá (UTC−5)
const AT = "2026-11-30T20:42:00.000Z";

function item(over: Partial<RedemptionNews> = {}): RedemptionNews {
  return { redemptionId: "r-1", rewardId: "cappuccino", cost: 300, storeId: "calle-93", at: AT, ...over };
}

function news(over: Partial<HomeNews> = {}): HomeNews {
  return { earned: 0, stamps: [], levelUp: null, ...over };
}

const names = (id: string) => (id === "calle-93" ? "Calle 93" : null);

describe("counterReceipts: what a fresh Home brings to open on the phone", () => {
  it("nothing new, nothing to open", () => {
    expect(counterReceipts(null, null, new Set())).toEqual([]);
    expect(counterReceipts(news({ earned: 40 }), null, new Set())).toEqual([]);
    expect(counterReceipts(news({ redeemedAtCounter: [], voided: [] }), null, new Set())).toEqual([]);
  });

  it("one receipt per redemption spent at the till and per redemption undone, oldest first", () => {
    const receipts = counterReceipts(
      news({ redeemedAtCounter: [item({ redemptionId: "r-2", at: "2026-11-30T21:00:00.000Z" })], voided: [item({ redemptionId: "r-1", at: "2026-11-30T20:00:00.000Z" })] }),
      null,
      new Set(),
    );
    expect(receipts.map((receipt) => receiptKey(receipt))).toEqual(["voided:r-1", "redeemed:r-2"]);
  });

  it("once per id: a receipt already shown is not opened again, and a repeated item counts once", () => {
    const twice = news({ redeemedAtCounter: [item(), item()] });
    expect(counterReceipts(twice, null, new Set())).toHaveLength(1);
    expect(counterReceipts(twice, null, new Set(["redeemed:r-1"]))).toEqual([]);
  });

  it("the same redemption spent and later undone opens two receipts", () => {
    const seen = new Set(["redeemed:r-1"]);
    expect(counterReceipts(news({ voided: [item()] }), null, seen).map((receipt) => receipt.kind)).toEqual(["voided"]);
  });

  it("leaves out the hand-over of the reward that was waiting on this phone, but not its void", () => {
    expect(counterReceipts(news({ redeemedAtCounter: [item({ redemptionId: "held-1" })] }), "held-1", new Set())).toEqual([]);
    expect(counterReceipts(news({ voided: [item({ redemptionId: "held-1" })] }), "held-1", new Set()).map((receipt) => receiptKey(receipt))).toEqual(["voided:held-1"]);
  });

  it("the server's empty lists open nothing", () => {
    expect(counterReceipts(news({ earned: 12, redeemedAtCounter: [], voided: [] }), "held-1", new Set())).toEqual([]);
  });
});

describe("receiptText: the words of the receipt", () => {
  const now = new Date("2026-11-30T21:00:00.000Z");

  it("a cappuccino spent at the till today: what, how much, where, when, what is left and how to object", () => {
    const receipt: CounterReceipt = { ...item(), kind: "redeemed" };
    const said = receiptText(receipt, { balance: 120, storeName: names, locale: "es-CO", now });
    expect(said.title).toBe("Canjeaste un Cappuccino");
    expect(said.lines).toEqual([`−300 cerezas · Calle 93 · ${clockTime(AT, "es-CO")}.`, "Te quedan 120 cerezas."]);
    expect(said.warning).toBe("¿No lo pediste? Dilo hoy en la barra y lo anulamos.");
    expect(said.done).toBe("Listo");
  });

  it("a house the app does not know is left out of the line, never shown as an id", () => {
    const said = receiptText({ ...item({ storeId: "bodega-x" }), kind: "redeemed" }, { balance: 0, storeName: names, locale: "es-CO", now });
    expect(said.lines[0]).toBe(`−300 cerezas · ${clockTime(AT, "es-CO")}.`);
  });

  it("each reward has its own title; an unknown one falls back to a plain sentence", () => {
    const ctx = { balance: 0, storeName: names, locale: "es-CO", now };
    expect(receiptText({ ...item({ rewardId: "invite", cost: 150 }), kind: "redeemed" }, ctx).title).toBe("Canjeaste un café para invitar");
    expect(receiptText({ ...item({ rewardId: "nope" as never }), kind: "redeemed" }, ctx).title).toBe(`Canjeaste: ${copy.ledger.redemptionPlain}`);
  });

  it("an old receipt (the app was closed) no longer says the lead can undo it today", () => {
    const said = receiptText({ ...item(), kind: "redeemed" }, { balance: 120, storeName: names, locale: "es-CO", now: new Date("2026-12-02T15:00:00.000Z") });
    expect(said.warning).toBeNull();
  });

  it("a redemption undone by a lead says the cerezas came back", () => {
    const said = receiptText({ ...item(), kind: "voided" }, { balance: 420, storeName: names, locale: "es-CO", now });
    expect(said.title).toBe("Se anuló tu canje de Cappuccino");
    expect(said.lines).toEqual(["Te devolvimos 300 cerezas."]);
    expect(said.warning).toBeNull();
    const ctx = { balance: 0, storeName: names, locale: "es-CO", now };
    expect(receiptText({ ...item({ rewardId: "invite", cost: 150 }), kind: "voided" }, ctx).title).toBe("Se anuló tu canje del café para invitar");
    expect(receiptText({ ...item({ rewardId: "nope" as never }), kind: "voided" }, ctx).title).toBe(`Se anuló tu canje: ${copy.ledger.redemptionPlain}`);
  });

  it("a negative balance is never shown", () => {
    expect(receiptText({ ...item(), kind: "redeemed" }, { balance: -5, storeName: names, locale: "es-CO", now }).lines[1]).toBe("Te quedan 0 cerezas.");
  });

  it("English has its own words for every line", () => {
    const words = en.counterRedeemed!;
    expect(words.titles?.cappuccino).toBe("You redeemed a Cappuccino");
    expect(words.line!(300, "Calle 93", "3:42 PM")).toBe("−300 cerezas · Calle 93 · 3:42 PM.");
    expect(words.left!(1200)).toBe("You have 1,200 cerezas left.");
  });
});

describe("sameDay", () => {
  it("compares calendar days on this phone's clock and refuses a broken date", () => {
    const now = new Date(2026, 10, 30, 23, 50);
    expect(sameDay(new Date(2026, 10, 30, 0, 5).toISOString(), now)).toBe(true);
    expect(sameDay(new Date(2026, 10, 29, 23, 59).toISOString(), now)).toBe(false);
    expect(sameDay("not a date", now)).toBe(false);
  });
});
