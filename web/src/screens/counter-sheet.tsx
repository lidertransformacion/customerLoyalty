import { motion } from "motion/react";
import { useEffect } from "react";

import { cardCode } from "../core/account";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { useCounterToken } from "../state/counter-token";
import { Press } from "../ui/press";
import { Qr } from "../ui/qr";
import { Sheet } from "../ui/sheet";

type Props = { open: boolean; onClose: () => void };

const SIZE = 230;

/**
 * The code for the counter. It is a signed token that lives two minutes and renews itself while
 * the sheet is open, so a screenshot is useless. While it is on screen the app asks the house
 * often whether the purchase was registered, and pours and celebrates when it was.
 * Without network it says so and points at the other way in: the cedula, said to the cashier.
 */
export function CounterSheet({ open, onClose }: Props) {
  const copy = useCopy();
  const { account, watchCounter } = useAccount();
  const { view, retry } = useCounterToken(open && account !== null);

  useEffect(() => {
    if (!open) return;
    return watchCounter();
  }, [open, watchCounter]);

  if (!account) return null;

  return (
    <Sheet open={open} onClose={onClose} kicker={copy.web.counterTitle} title={copy.casa.scanTitle}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, paddingBottom: 8 }} data-testid="counter-sheet" data-state={view.kind}>
        <div style={{ fontSize: 14, color: "var(--smoke)", textAlign: "center", lineHeight: 1.4 }}>{account.activeRedemption ? copy.counter.waiting : copy.casa.scanLead}</div>

        <motion.div
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", stiffness: 220, damping: 22 }}
          style={{ background: "#fff", padding: 14, borderRadius: 24, boxShadow: "0 20px 50px -24px rgba(27,22,18,0.5)" }}
        >
          {view.kind === "ready" ? (
            <Qr value={view.token} size={SIZE} />
          ) : view.kind === "offline" ? (
            <div style={{ width: SIZE, height: SIZE, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, textAlign: "center", padding: 10 }} data-testid="counter-offline">
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="var(--roast)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M1.5 8.8a16 16 0 0 1 21 0" />
                <path d="M5 12.5a11 11 0 0 1 14 0" />
                <path d="M8.5 16.1a6 6 0 0 1 7 0" />
                <path d="M12 20h.01" />
                <path d="M3.5 3.5l17 17" stroke="#fff" strokeWidth="4.5" />
                <path d="M3.5 3.5l17 17" />
              </svg>
              <div className="serif" style={{ fontSize: 22 }}>{copy.counter.offlineTitle}</div>
              <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.counter.offlineBody}</div>
              <Press className="chip" style={{ background: "var(--cream)" }} onClick={retry} data-testid="counter-retry">
                {copy.counter.retry}
              </Press>
            </div>
          ) : (
            <motion.div
              style={{ width: SIZE, height: SIZE, borderRadius: 20, background: "var(--cream)", display: "grid", placeItems: "center", fontSize: 14, color: "var(--smoke)" }}
              animate={{ opacity: [0.55, 1, 0.55] }}
              transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
              data-testid="counter-loading"
            >
              {copy.counter.loading}
            </motion.div>
          )}
        </motion.div>

        {view.kind === "ready" && view.stale ? (
          <div style={{ fontSize: 13, color: "var(--roast)", textAlign: "center" }} data-testid="counter-stale">{copy.counter.staleNote}</div>
        ) : null}

        <div style={{ textAlign: "center" }}>
          <div className="serif" style={{ fontSize: 22 }}>{account.name}</div>
          <div style={{ fontSize: 13, color: "var(--smoke)", letterSpacing: 1.2 }} data-testid="counter-cedula">{account.hasCedula ? copy.settings.cedulaLine(account.cedulaMasked) : copy.settings.phoneLine(cardCode(account))}</div>
        </div>
        <div style={{ fontSize: 12, color: "var(--smoke)", textAlign: "center", lineHeight: 1.45, maxWidth: 300 }}>
          {copy.counter.renews} {copy.counter.fallback}
        </div>
        <div style={{ fontSize: 12, color: "var(--smoke)" }}>{copy.casa.bright}</div>
      </div>
    </Sheet>
  );
}
