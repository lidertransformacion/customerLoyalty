import { motion } from "motion/react";
import { useMemo, useState } from "react";

import { withSign } from "@/src/format";

import { clockTime, ledgerLabel, stampLabel, type Account } from "../core/account";
import { dayKey, historyDays, historyItems, relativeDay, type HistoryItem } from "../core/history";
import { useCopy, useLocale } from "../i18n";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Stamps } from "../ui/stamps";

type Copy = ReturnType<typeof useCopy>;

/** The member's own time zone: the days of the statement are cut where they live. */
function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Bogota";
  } catch {
    return "America/Bogota";
  }
}

/**
 * «Historial»: the ledger as a bank statement, by day. Each purchase is one line with the house, the
 * time, the ticket and the cerezas it earned (and why); a reward, a purchase undone and the welcome
 * are lines of their own. Older pages come with «Ver más».
 */
export function HistorySection({ account, loadOlder, heading: titled = true }: { account: Account; loadOlder: () => Promise<void>; /** False: the page above already says «Historial». */ heading?: boolean }) {
  const copy = useCopy();
  const { date, market } = useLocale();
  const [loading, setLoading] = useState(false);
  const zone = useMemo(timeZone, []);
  const days = useMemo(() => historyDays(historyItems(account.ledger), zone), [account.ledger, zone]);
  const today = dayKey(new Date().toISOString(), zone);
  const hasPurchases = days.some((day) => day.items.some((item) => item.kind === "purchase"));

  const heading = (day: string, at: string) => {
    const relative = relativeDay(day, today);
    return relative === "today" ? copy.homeSections.today : relative === "yesterday" ? copy.homeSections.yesterday : date(at);
  };

  return (
    <div data-testid="history">
      {titled ? (
        <>
          <h2 className="serif" style={{ fontSize: 26, margin: 0 }}>{copy.homeSections.historyTitle}</h2>
          <div style={{ fontSize: 13, color: "var(--smoke)", margin: "4px 0 0" }}>{copy.homeSections.historyNote}</div>
        </>
      ) : null}

      {!hasPurchases ? (
        <Glass flat className="history-empty" data-testid="history-empty">
          <Stamps stamps={0} total={3} size={30} label={copy.homeSections.emptyTitle} testId="history-empty-seals" />
          <div className="serif" style={{ fontSize: 21, marginTop: 12 }}>{copy.homeSections.emptyTitle}</div>
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 6, lineHeight: 1.45 }}>{copy.homeSections.emptyBody}</div>
        </Glass>
      ) : null}

      {days.map((day, dayIndex) => (
        <motion.section
          key={day.day}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 28, delay: Math.min(dayIndex, 4) * 0.04 }}
          style={{ marginTop: 20 }}
          data-testid="history-day"
          data-day={day.day}
        >
          <div className="kicker" style={{ marginBottom: 8 }}>{heading(day.day, day.items[0]!.at)}</div>
          <Glass flat className="history-group">
            {day.items.map((item) => (
              <HistoryRow key={item.key} item={item} copy={copy} time={clockTime(item.at, market.locale)} />
            ))}
          </Glass>
        </motion.section>
      ))}

      {account.olderMovements ? (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 18 }}>
          <Press
            className="chip"
            style={{ background: "var(--cream)", minHeight: 44, padding: "0 22px" }}
            disabled={loading}
            onClick={() => {
              setLoading(true);
              void loadOlder().finally(() => setLoading(false));
            }}
            data-testid="history-more"
          >
            {loading ? copy.homeSections.loading : copy.homeSections.more}
          </Press>
        </div>
      ) : days.length > 0 ? (
        <div style={{ fontSize: 12, color: "var(--smoke)", textAlign: "center", marginTop: 18 }} data-testid="history-end">{copy.homeSections.end}</div>
      ) : null}
    </div>
  );
}

function HistoryRow({ item, copy, time }: { item: HistoryItem; copy: Copy; time: string }) {
  const { money } = useLocale();
  const store = item.storeName ?? null;
  const first = item.entries[item.entries.length - 1]!;
  let title: string;
  const details: string[] = [];
  if (item.kind === "purchase") {
    title = store ? copy.homeSections.purchaseAt(store) : copy.homeSections.purchase;
    if (item.stamps.length > 0) {
      const labels = item.stamps.map((stamp) => stampLabel(stamp.key, stamp.family, copy)).join(", ");
      details.push(copy.homeSections.sealNew(item.stampBonus, labels));
    }
    if (item.grainBonus > 0) details.push(copy.homeSections.grainIncluded(item.grainBonus));
    if (item.prepaidBonus > 0) details.push(copy.homeSections.prepaidIncluded(item.prepaidBonus));
    if (item.tierBonus > 0) details.push(copy.homeSections.tierIncluded(item.tierBonus, copy.tiers.names[item.tier ?? "plata"]));
    if (item.debtPaid > 0) details.push(copy.homeSections.debtPaid(item.debtPaid));
  } else if (item.kind === "reversal") {
    title = store ? copy.homeSections.reversedAt(store) : copy.homeSections.reversed;
    if (item.debtLeft > 0) details.push(copy.homeSections.debtLeft(item.debtLeft));
  } else {
    title = ledgerLabel(first, copy);
  }
  const meta = [time, item.kind === "purchase" && item.amountCop ? money(item.amountCop) : null, item.kind !== "purchase" && item.kind !== "reversal" && store ? store : null]
    .filter(Boolean)
    .join(" · ");
  const negative = item.total < 0;
  return (
    <div className="history-row" data-testid="history-row" data-kind={item.kind}>
      <span className={`history-icon ${item.kind}`} aria-hidden="true">
        <HistoryIcon kind={item.kind} />
      </span>
      <div className="grow">
        <div style={{ fontWeight: 500, fontSize: 15, lineHeight: 1.25 }}>{title}</div>
        <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 2 }}>{meta}</div>
        {details.map((line) => (
          <div key={line} style={{ fontSize: 12.5, color: item.kind === "reversal" ? "var(--roast)" : "var(--brujula-blue-text)", marginTop: 3, lineHeight: 1.35 }} data-testid="history-detail">
            {line}
          </div>
        ))}
      </div>
      <div style={{ textAlign: "right", flexShrink: 0 }}>
        <div className="serif" style={{ fontSize: 19, color: negative ? "var(--roast)" : "var(--ink)", fontVariantNumeric: "tabular-nums" }} data-testid="history-amount">
          {item.total === 0 ? "0" : withSign(item.total)}
        </div>
        <div style={{ fontSize: 11, color: "var(--smoke)" }}>{copy.homeSections.cerezas}</div>
      </div>
    </div>
  );
}

function HistoryIcon({ kind }: { kind: HistoryItem["kind"] }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (kind === "purchase")
    return (
      <svg {...common}>
        <path d="M5 8h12v5.5A5.5 5.5 0 0 1 11.5 19h-1A5.5 5.5 0 0 1 5 13.5Z" />
        <path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17" />
        <path d="M9 3.5c0 1.2-1 1.2-1 2.4M12.5 3.5c0 1.2-1 1.2-1 2.4" />
      </svg>
    );
  if (kind === "redemption" || kind === "returned")
    return (
      <svg {...common}>
        <rect x="3.5" y="8" width="17" height="12" rx="2" />
        <path d="M12 8v12M3.5 12.5h17" />
        <path d="M12 8c-1.5-3.5-5.5-4-5.5-1.5S10 8 12 8Zm0 0c1.5-3.5 5.5-4 5.5-1.5S14 8 12 8Z" />
      </svg>
    );
  if (kind === "reversal")
    return (
      <svg {...common}>
        <path d="M9 14 4 9l5-5" />
        <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
      </svg>
    );
  // the welcome and anything else of the house: the compass of the seal
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 6.6 15.3 15.8 12 13.6 8.7 15.8Z" fill="currentColor" stroke="none" />
    </svg>
  );
}
