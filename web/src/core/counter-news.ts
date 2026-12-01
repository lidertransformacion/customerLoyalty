import type { HomeNews, RedemptionNews } from "@/src/contract/api";
import { rewardById } from "@/src/data/rules";
import { copy } from "@/src/i18n/strings";

import { clockTime, type Text } from "./account";

/**
 * What the phone shows about a reward it did not ask for.
 *
 * A cashier can spend cerezas at the till straight from the member's code (`news.redeemedAtCounter`),
 * and a lead can undo a redemption (`news.voided`, the cerezas came back). Each one opens a receipt
 * on the phone, once per redemption, so the member sees at once what was spent on their account and
 * can say so at the counter the same day if they did not ask for it.
 *
 * Pure: no window, no clock of its own (the time is handed in).
 */

export type ReceiptKind = "redeemed" | "voided";

export type CounterReceipt = RedemptionNews & { kind: ReceiptKind };

/** One receipt per redemption and kind: a redemption spent and later undone opens two, never the same one twice. */
export function receiptKey(receipt: Pick<CounterReceipt, "kind" | "redemptionId">): string {
  return `${receipt.kind}:${receipt.redemptionId}`;
}

/**
 * The receipts a fresh Home brings, oldest first, leaving out the ones already shown (`seen`) and
 * the hand-over of the reward that was waiting on this phone (`waitingId`): that one is told by
 * `redemptionOutcome`. A void of it still opens its receipt.
 */
export function counterReceipts(news: HomeNews | null, waitingId: string | null, seen: ReadonlySet<string>): CounterReceipt[] {
  if (!news) return [];
  const found: CounterReceipt[] = [];
  const add = (items: RedemptionNews[] | undefined, kind: ReceiptKind) => {
    for (const item of items ?? []) {
      // the waiting reward handed over is told as "Entregado"; if a lead then undid it, that still opens its receipt
      if (!item || typeof item.redemptionId !== "string" || (kind === "redeemed" && item.redemptionId === waitingId)) continue;
      const receipt: CounterReceipt = { ...item, kind };
      const key = receiptKey(receipt);
      if (seen.has(key) || found.some((other) => receiptKey(other) === key)) continue;
      found.push(receipt);
    }
  };
  add(news.redeemedAtCounter, "redeemed");
  add(news.voided, "voided");
  return found.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Whether `at` fell on the same calendar day as `now`, on this phone's clock. */
export function sameDay(at: string, now: Date): boolean {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return false;
  return when.getFullYear() === now.getFullYear() && when.getMonth() === now.getMonth() && when.getDate() === now.getDate();
}

export type ReceiptText = {
  kicker: string;
  title: string;
  /** Plain sentences, in order. */
  lines: string[];
  /** "¿No lo pediste?…": only for a redemption made today, while the lead can still undo it. */
  warning: string | null;
  done: string;
};

export type ReceiptContext = {
  /** Cerezas now, as the server counts them. */
  balance: number;
  /** The short name of a house, or null when the app does not know it. */
  storeName: (storeId: string) => string | null;
  locale: string;
  now: Date;
  text?: Text;
};

function rewardName(rewardId: string, text: Text): string {
  return rewardById(rewardId) ? text.rewards[rewardId as keyof Text["rewards"]].name : text.ledger.redemptionPlain;
}

/** Each reward has its own sentence (the article changes); an unknown one gets the plain form. */
function rewardTitle(rewardId: string, kind: ReceiptKind, text: Text): string {
  const words = text.counterRedeemed;
  const titles = (kind === "voided" ? words.voidedTitles : words.titles) as Record<string, string>;
  if (Object.prototype.hasOwnProperty.call(titles, rewardId)) return titles[rewardId]!;
  const name = rewardName(rewardId, text);
  return kind === "voided" ? words.voidedTitle(name) : words.title(name);
}

/** The words of one receipt. */
export function receiptText(receipt: CounterReceipt, context: ReceiptContext): ReceiptText {
  const text = context.text ?? copy;
  const words = text.counterRedeemed;
  if (receipt.kind === "voided") {
    return {
      kicker: words.kicker,
      title: rewardTitle(receipt.rewardId, "voided", text),
      lines: [words.voidedBody(receipt.cost)],
      warning: null,
      done: words.done,
    };
  }
  const store = receipt.storeId ? context.storeName(receipt.storeId) : null;
  return {
    kicker: words.kicker,
    title: rewardTitle(receipt.rewardId, "redeemed", text),
    lines: [words.line(receipt.cost, store, clockTime(receipt.at, context.locale)), words.left(Math.max(0, context.balance))],
    warning: sameDay(receipt.at, context.now) ? words.notYou : null,
    done: words.done,
  };
}
