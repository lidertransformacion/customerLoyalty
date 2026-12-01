import { useMemo } from "react";

import { receiptText, type CounterReceipt } from "../core/counter-news";
import { useCopy, useLocale } from "../i18n";
import { useConfig } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";

type Props = {
  receipt: CounterReceipt | null;
  /** Cerezas now, as the server counts them. */
  balance: number;
  onClose: () => void;
};

/**
 * The receipt of a reward the member did not ask for on the phone: a cashier spent cerezas at the
 * till from the code, or a lead undid a redemption. It opens once per redemption, says what, how
 * much, where and when, what is left, and, the same day, that it can still be undone at the counter.
 * The movement also stays in the history as a ledger line.
 */
export function RedeemedSheet({ receipt, balance, onClose }: Props) {
  const copy = useCopy();
  const { market } = useLocale();
  const config = useConfig();

  const said = useMemo(() => {
    if (!receipt) return null;
    const storeName = (id: string): string | null => {
      const names = copy.stores.names as Record<string, string>;
      if (Object.prototype.hasOwnProperty.call(names, id)) return names[id] ?? null;
      return config.stores.find((store) => store.id === id)?.name ?? null;
    };
    return receiptText(receipt, { balance, storeName, locale: market.locale, now: new Date(), text: copy });
  }, [receipt, balance, copy, config.stores, market.locale]);

  return (
    <Sheet open={receipt !== null} onClose={onClose} kicker={said?.kicker} title={said?.title}>
      {receipt && said ? (
        <div data-testid="redeemed-sheet" data-kind={receipt.kind}>
          {said.lines.map((line, index) => (
            <div
              key={index}
              className={index === 0 && receipt.kind === "redeemed" ? "serif" : undefined}
              style={index === 0 && receipt.kind === "redeemed" ? { fontSize: 20, color: "var(--roast)", fontVariantNumeric: "tabular-nums" } : { fontSize: 15, color: "var(--smoke)", lineHeight: 1.45, marginTop: 6 }}
              data-testid={`redeemed-line-${index}`}
            >
              {line}
            </div>
          ))}
          {said.warning ? (
            <Glass flat style={{ padding: 14, marginTop: 14, background: "rgba(122,67,40,0.08)" }} data-testid="redeemed-warning">
              <div style={{ fontSize: 14, color: "var(--ink)", lineHeight: 1.45 }}>{said.warning}</div>
            </Glass>
          ) : null}
          <Press className="ink-button" style={{ marginTop: 16 }} onClick={onClose} data-testid="redeemed-done">
            {said.done}
          </Press>
        </div>
      ) : null}
    </Sheet>
  );
}
