import { storeName } from "@/src/data/program";
import { copy } from "@/src/i18n/strings";

import {
  orderTotal,
  type Action,
  type Clock,
  type Demo,
  type Draft,
  type Effect,
  type PaidWith,
  type PlacedOrder,
  type Text,
  type WalletMovement,
} from "./account";

/**
 * The simulated flows of the trial version: a top-up, an order sent from the table, a courtesy.
 *
 * They are switched off for the pilot by the server's flags and their screens stay in the app for
 * the day each one gets a real route. Until then they can only be tried in a development build,
 * where this reducer keeps a pretend balance in memory. It never touches a cereza, a stamp or a
 * level: those come from the server and from nowhere else. Pure: time and randomness are injected.
 */

export type DemoAction = Extract<Action, { type: "postOrder" | "clearLastOrder" | "claimCourtesy" | "topUp" }>;

export type DemoResult = { demo: Demo; draft: Draft; effect: Effect };

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function letters(count: number, clock: Clock): string {
  let out = "";
  for (let i = 0; i < count; i += 1) {
    out += ALPHABET[Math.floor(clock.random() * ALPHABET.length)] ?? "L";
  }
  return out;
}

function walletMovement(clock: Clock, label: string, amount: number, reference: string): WalletMovement {
  return {
    id: `${clock.now().getTime()}-${clock.random().toString(36).slice(2, 7)}`,
    date: clock.now().toISOString(),
    label,
    amount,
    reference,
  };
}

export function isDemoAction(action: Action): action is DemoAction {
  return action.type === "postOrder" || action.type === "clearLastOrder" || action.type === "claimCourtesy" || action.type === "topUp";
}

export function reduceDemo(demo: Demo, draft: Draft, storeId: string, action: DemoAction, clock: Clock, text: Text = copy): DemoResult {
  switch (action.type) {
    case "topUp": {
      // Nothing was charged. Loading the balance earns nothing.
      const amount = Math.round(action.amount);
      if (!Number.isFinite(amount) || amount <= 0) return { demo, draft, effect: {} };
      const label =
        action.method === "register"
          ? text.wallet.ledger.topUpAtRegister(storeName(action.storeId ?? storeId))
          : text.wallet.ledger.topUp(action.bank ?? "PSE");
      return {
        demo: { ...demo, balance: demo.balance + amount, walletMovements: [walletMovement(clock, label, amount, action.reference), ...demo.walletMovements] },
        draft,
        effect: { note: text.wallet.notes.toppedUp(amount), celebrate: true },
      };
    }

    case "postOrder": {
      const total = orderTotal(draft.order);
      if (total.count === 0) return { demo, draft, effect: { note: text.notes.emptyTable, warn: true } };
      const paidWith: PaidWith = action.payWith ?? "register";
      if (paidWith === "balance" && demo.balance < total.price) {
        return { demo, draft, effect: { note: text.wallet.notes.insufficient(total.price - demo.balance), warn: true } };
      }
      const code = `P-${letters(4, clock)}`;
      const placed: PlacedOrder = {
        code,
        mode: action.mode,
        table: draft.table,
        storeId,
        at: clock.now().toISOString(),
        lines: draft.order,
        // an estimate: the cerezas are counted by the server when the counter registers the ticket
        points: total.points,
        paidWith,
      };
      const paid =
        paidWith === "balance"
          ? {
              balance: demo.balance - total.price,
              walletMovements: [walletMovement(clock, text.wallet.ledger.order(code), -total.price, code), ...demo.walletMovements],
            }
          : {};
      return {
        demo: { ...demo, ...paid, lastOrder: placed },
        draft: { ...draft, order: [] },
        effect: { ...(paidWith === "balance" ? { note: text.wallet.notes.paidOrder(total.price) } : {}), celebrate: true },
      };
    }

    case "clearLastOrder": {
      const { lastOrder: _dropped, ...rest } = demo;
      return { demo: rest, draft, effect: {} };
    }

    case "claimCourtesy": {
      const title = text.courtesy.catalog[action.courtesy.kind].title(storeName(action.courtesy.storeId));
      return { demo, draft, effect: { note: text.courtesy.activated(title), celebrate: true } };
    }

    default:
      return { demo, draft, effect: {} };
  }
}
