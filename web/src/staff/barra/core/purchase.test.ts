import { describe, expect, it } from "vitest";

import {
  amountProblem,
  backToEdit,
  failed,
  formatAmountTyping,
  formatReceiptTyping,
  groupThousands,
  openPurchase,
  parseAmount,
  purchaseRequest,
  receiptProblem,
  refusalOnField,
  review,
  startSending,
  succeeded,
  typeAmount,
  typeReceipt,
} from "./purchase";

describe("the amount, with thousands as typed", () => {
  it("groups the digits with dots while typing", () => {
    expect(groupThousands("50000")).toBe("50.000");
    expect(groupThousands("1234567")).toBe("1.234.567");
    expect(groupThousands("999")).toBe("999");
    expect(formatAmountTyping("5")).toBe("5");
    expect(formatAmountTyping("50000")).toBe("50.000");
    expect(formatAmountTyping("50.000")).toBe("50.000");
    expect(formatAmountTyping("$ 50,000")).toBe("50.000");
    expect(formatAmountTyping("050000")).toBe("50.000");
    expect(formatAmountTyping("")).toBe("");
    // a stray extra digit cannot run away: seven digits at most
    expect(formatAmountTyping("123456789")).toBe("1.234.567");
  });

  it("reads the pesos back", () => {
    expect(parseAmount("50.000")).toBe(50000);
    expect(parseAmount("")).toBeNull();
  });

  it("keeps the counter's range", () => {
    expect(amountProblem("")).toBe("required");
    expect(amountProblem("0")).toBe("required");
    expect(amountProblem("999")).toBe("low");
    expect(amountProblem("1.000")).toBeNull();
    expect(amountProblem("300.000")).toBeNull();
    expect(amountProblem("300.001")).toBe("high");
  });
});

describe("the receipt", () => {
  it("is the whole Odoo order reference, however it is typed", () => {
    expect(receiptProblem("")).toBe("required");
    expect(receiptProblem("36725-033-0118")).toBeNull();
    expect(receiptProblem("00367-033-0118")).toBeNull();
    expect(receiptProblem("Orden 00367-033-0118")).toBeNull();
    expect(receiptProblem("367 33 118")).toBeNull();
    expect(receiptProblem("0118")).toBe("invalid");
    expect(receiptProblem("003670330118")).toBe("invalid");
  });

  it("takes the shape of the printed reference while it is typed", () => {
    const steps = ["0", "00", "003", "0036", "00367", "003670", "0036703", "00367033", "003670330", "0036703301", "00367033011", "003670330118"];
    const shown: string[] = [];
    let field = "";
    for (const step of steps) {
      // the field sends back what it shows plus the next digit
      field = formatReceiptTyping(field + step.slice(-1));
      shown.push(field);
    }
    expect(shown.slice(-1)[0]).toBe("00367-033-0118");
    expect(shown[5]).toBe("00367-0");
    expect(shown[8]).toBe("00367-033-0");
    // a thirteenth digit does not run away
    expect(formatReceiptTyping("00367-033-01189")).toBe("00367-033-0118");
  });

  it("keeps the segments the cashier separates, and drops the word Orden and anything else", () => {
    expect(formatReceiptTyping("367 33 118")).toBe("367-33-118");
    expect(formatReceiptTyping("367-")).toBe("367-");
    expect(formatReceiptTyping("Orden 00367-033-0118")).toBe("00367-033-0118");
    expect(formatReceiptTyping("orden: 00367 - 033 - 0118")).toBe("00367-033-0118");
    expect(formatReceiptTyping("00367-0330")).toBe("00367-033-0");
    expect(formatReceiptTyping("abc")).toBe("");
    expect(formatReceiptTyping("")).toBe("");
  });

  it("deleting the hyphen leaves the digits alone", () => {
    expect(formatReceiptTyping("00367")).toBe("00367");
    expect(formatReceiptTyping("00367-")).toBe("00367-");
  });

  it("suspects the member's cedula typed as the order", () => {
    // 1020304050 typed on the keypad becomes 10203-040-50: a valid shape, but it is the cedula
    expect(receiptProblem(formatReceiptTyping("1020304050"), "4050")).toBe("cedula");
    expect(receiptProblem(formatReceiptTyping("1020304050"), "9999")).toBeNull();
    // the padded twelve digits of a real receipt are never taken for a cedula
    expect(receiptProblem("00367-033-0118", "0118")).toBeNull();
  });
});

describe("the form", () => {
  it("makes its key when it opens and keeps it through edits, retries and corrections", () => {
    let form = openPurchase("key-1");
    form = typeReceipt(form, "36725-033-0118");
    form = typeAmount(form, "50000");
    expect(form.amount).toBe("50.000");
    form = review(form);
    expect(form.step).toBe("confirm");
    form = startSending(form);
    expect(form.step).toBe("sending");
    form = failed(form, "network");
    expect(form).toMatchObject({ step: "confirm", key: "key-1", failure: { code: "network" } });
    form = startSending(form);
    form = failed(form, "timeout");
    form = backToEdit(form);
    form = typeAmount(form, "51000");
    form = review(form);
    expect(form.key).toBe("key-1");
    expect(succeeded(startSending(form))).toMatchObject({ step: "done", key: "key-1" });
  });

  it("stops at the fields with what is wrong", () => {
    const form = review(typeAmount(typeReceipt(openPurchase("k"), "0118"), "500"));
    expect(form.step).toBe("edit");
    expect(form.problems).toEqual({ receipt: "invalid", amount: "low" });
    // typing clears that field's problem only
    expect(typeReceipt(form, "36725-033-0118").problems).toEqual({ receipt: null, amount: "low" });
  });

  it("goes back to the fields when the server refuses what was typed", () => {
    const sending = startSending(review(typeAmount(typeReceipt(openPurchase("k"), "36725-033-0118"), "50000")));
    expect(failed(sending, "receipt_already_registered")).toMatchObject({
      step: "edit",
      problems: { receipt: "taken" },
      failure: { code: "receipt_already_registered" },
    });
    expect(failed(sending, "receipt_format_invalid", { receiptRef: "cedula" }).problems.receipt).toBe("cedula");
    expect(failed(sending, "receipt_format_invalid", { receiptRef: "invalid" }).problems.receipt).toBe("invalid");
    expect(failed(sending, "amount_out_of_range").step).toBe("edit");
    expect(refusalOnField(failed(sending, "receipt_already_registered"))).toBe(true);
    expect(failed(sending, "member_daily_limit").step).toBe("confirm");
    expect(refusalOnField(failed(sending, "member_daily_limit"))).toBe(false);
  });

  it("stops before sending when the order is the cedula on screen", () => {
    const form = review(typeAmount(typeReceipt(openPurchase("k", { cedulaLast4: "4050" }), "1020304050"), "50000"));
    expect(form.step).toBe("edit");
    expect(form.problems.receipt).toBe("cedula");
  });

  it("builds the request with the receipt as typed and the pesos as a number", () => {
    const form = review(typeAmount(typeReceipt(openPurchase("k"), "  36725-033-0118 "), "50.000"));
    expect(purchaseRequest(form, "LBR1.x")).toEqual({ memberRef: "LBR1.x", receiptRef: "36725-033-0118", amountCop: 50000 });
    expect(purchaseRequest(openPurchase("k"), "LBR1.x")).toBeNull();
  });

  it("ignores typing outside the fields step", () => {
    const confirm = review(typeAmount(typeReceipt(openPurchase("k"), "36725-033-0118"), "50000"));
    expect(typeAmount(confirm, "1")).toBe(confirm);
    expect(typeReceipt(confirm, "1")).toBe(confirm);
  });
});
