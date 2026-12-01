import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import type { MemberTierView, MeTierResponse, TierLevelView, TierPerkView } from "@/src/contract/api";
import { TIERS, type Tier, type TierPerkIcon } from "@/src/data/rules";

import { sealCollection } from "../core/seals";
import { cardStates, multiplierTimes, needsLine, progressLine, tierChart, tierDate, tierProgress, type CardState } from "../core/tier";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { api } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { Segments } from "../ui/segments";
import { PerkIcon } from "../ui/perk-icon";
import { MemberCard } from "./home-card";
import { TierCard, TierCardFace } from "../ui/tier-card";
import "./tier.css";

/**
 * «Tu tarjeta» (`/tarjeta`, schema 7): the member's card large (tap to turn it), how far the next
 * one is, the four cards in miniature (the member's highlighted, the ones above locked with what
 * they ask), the six-month chart against the next card's pace, what each card gives, how going
 * down works, and a short FAQ. Reads `GET /me/tier` for the table of cards; the account (Home's
 * answer) already carries the member's own card.
 */

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; data: MeTierResponse };

export function TierScreen() {
  const copy = useCopy();
  const t = copy.tiers;
  const { lang, money } = useLocale();
  const navigate = useNavigate();
  const { account } = useAccount();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoad((current) => (current.status === "ready" ? current : { status: "loading" }));
    void api.call("tiers.mine", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setLoad(result.ok ? { status: "ready", data: result.data } : { status: "error" });
    });
    return () => controller.abort();
  }, [attempt]);

  const tier: MemberTierView | null = load.status === "ready" ? load.data.tier : (account?.tier ?? null);
  const levels = load.status === "ready" ? load.data.levels : null;
  const [picked, setPicked] = useState<Tier | null>(null);
  const shown: Tier = picked ?? (tier ? (tier.next?.tier ?? tier.current) : "cafe");

  return (
    <Screen direction="up" testId="tier-screen">
      <div className="pad pad-top row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <div className="kicker">{t.kicker}</div>
          <h1 className="serif" style={{ fontSize: 32, margin: "4px 0 0" }}>{t.title}</h1>
        </div>
        <Press quiet onClick={() => navigate(-1)} className="chip" style={{ background: "var(--cream)", minHeight: 40 }} data-testid="tier-close">
          {copy.web.close}
        </Press>
      </div>

      <div className="scroll pad tier-screen" style={{ paddingTop: 10, paddingBottom: "calc(var(--sab) + 48px)" }}>
        {!tier ? (
          load.status === "error" ? (
            <Glass flat className="tier-notice" data-testid="tier-error">
              <p>{t.failed}</p>
              <Press className="ghost-button" onClick={() => setAttempt((n) => n + 1)} data-testid="tier-retry">{t.retry}</Press>
            </Glass>
          ) : (
            <p className="tier-muted" data-testid="tier-loading">{t.loading}</p>
          )
        ) : (
          <>
            <p className="tier-lead">{t.lead}</p>

            <div className="tier-hero">
              <TierCard
                tier={tier.current}
                seals={sealCollection(account?.stamps ?? 0).filled}
                name={account?.name ?? ""}
                cedulaMasked={account?.cedulaMasked ?? ""}
                cerezas={account?.points ?? 0}
                memberSince={account?.createdAt ?? tier.since}
                testId="tier-hero"
              />
            </div>

            <div className="tier-status" data-testid="tier-status">
              <span className="tier-pill" data-tier={tier.current} data-testid="tier-multiplier">
                {t.multiplier(multiplierTimes(tier.multiplierPermille, lang))}
              </span>
              <span className="tier-muted">{t.since(tierDate(tier.since.slice(0, 10), copy.months))}</span>
            </div>
            <p className="tier-progress-line" data-testid="tier-progress-line">{progressLine(tier, t, money, copy.months)}</p>
            {tier.graceUntil ? <p className="tier-muted" data-testid="tier-grace-hint">{t.graceHint(tier.keep.minVisits, money(tier.keep.minSpendCop))}</p> : null}

            <Meters tier={tier} />

            <section className="tier-section" data-testid="tier-cards">
              <h2 className="tier-h2 serif">{t.allCards}</h2>
              <p className="tier-muted">{t.allCardsLead}</p>
              <div className="tier-minis" role="list">
                {cardStates(tier.current).map(({ tier: card, state }) => (
                  <MiniCard
                    key={card}
                    tier={card}
                    state={state}
                    selected={shown === card}
                    level={levels?.find((level) => level.tier === card) ?? null}
                    onPick={() => setPicked(card)}
                    seals={card === tier.current ? sealCollection(account?.stamps ?? 0).filled : 0}
                  />
                ))}
              </div>
              {levels ? <Perks level={levels.find((level) => level.tier === shown) ?? levels[0]!} current={tier.current} /> : null}
            </section>

            <TierChartCard tier={tier} />

            <section className="tier-section" data-testid="tier-down">
              <h2 className="tier-h2 serif">{t.howDown}</h2>
              <p className="tier-body">{t.howDownBody(tier.window.days, tier.graceDays)}</p>
            </section>

            <section className="tier-section" data-testid="tier-faq">
              <h2 className="tier-h2 serif">{t.faqTitle}</h2>
              <div className="tier-faq">
                {t.faq.map((item, index) => (
                  <details key={item.q} className="tier-faq-item">
                    <summary data-testid={`tier-faq-${index}`}>{item.q}</summary>
                    <p>{item.a}</p>
                  </details>
                ))}
              </div>
              <p className="tier-muted tier-foot">{t.informational}</p>
            </section>
          </>
        )}
      </div>
    </Screen>
  );
}

/* ------------------------------------------------------------------ */

function Meters({ tier }: { tier: MemberTierView }) {
  const copy = useCopy();
  const t = copy.tiers;
  const { money } = useLocale();
  const progress = tierProgress(tier);
  if (!tier.next) return null;
  const rows: { key: string; label: string; share: number; text: string }[] = [
    { key: "visits", label: t.visits, share: progress.shares.visits, text: t.of(String(tier.activity.visits), String(tier.next.minVisits)) },
    { key: "spend", label: t.spend, share: progress.shares.spend, text: t.of(money(tier.activity.spendCop), money(tier.next.minSpendCop)) },
  ];
  if (tier.next.minStores > 1) rows.push({ key: "stores", label: t.stores, share: progress.shares.stores, text: t.of(String(tier.activity.stores), String(tier.next.minStores)) });
  return (
    <Glass flat className="tier-meters" data-testid="tier-meters">
      <div className="kicker">{t.window(tier.window.days)}</div>
      {rows.map((row) => (
        <div key={row.key} className="tier-meter" data-testid={`tier-meter-${row.key}`}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span>{row.label}</span>
            <span className="tier-meter-value">{row.text}</span>
          </div>
          <div className="tier-meter-track" data-next={tier.next?.tier}>
            <span style={{ width: `${Math.round(row.share * 100)}%` }} />
          </div>
        </div>
      ))}
    </Glass>
  );
}

/* ------------------------------------------------------------------ */

function MiniCard({ tier, state, selected, level, onPick, seals }: { tier: Tier; state: CardState; selected: boolean; level: TierLevelView | null; onPick: () => void; seals: number }) {
  const copy = useCopy();
  const t = copy.tiers;
  const { lang, money } = useLocale();
  const tag = state === "current" ? t.yours : state === "reached" ? t.reached : t.locked;
  return (
    <Press quiet type="button" className="tier-mini" data-state={state} aria-pressed={selected} onClick={onPick} data-testid={`tier-mini-${tier}`} role="listitem">
      <TierCardFace tier={tier} side="front" size="mini" seals={seals} locked={state === "locked"} testId={`tier-mini-face-${tier}`} />
      <span className="tier-mini-name">{t.names[tier]}</span>
      <span className="tier-mini-tag" data-state={state}>{tag}</span>
      {level ? <span className="tier-mini-needs">{needsLine(level, t, money)}</span> : null}
      {level ? <span className="tier-mini-needs">{t.multiplier(multiplierTimes(level.multiplierPermille, lang))}</span> : null}
    </Press>
  );
}

/* ------------------------------------------------------------------ */

/** What a card gives, grouped: the multiplier first, then the perks by kind, the secret last. */
function Perks({ level, current }: { level: TierLevelView; current: Tier }) {
  const copy = useCopy();
  const t = copy.tiers;
  const { lang } = useLocale();
  const order: TierPerkIcon[] = ["coffee", "coworking", "meeting", "event", "gift", "surprise"];
  const perks = [...level.perks].sort((a, b) => Number(a.secret) - Number(b.secret) || order.indexOf(a.icon) - order.indexOf(b.icon));
  return (
    <Glass flat className="tier-perks" data-tier={level.tier} data-testid={`tier-perks-${level.tier}`}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h3 className="serif">{t.card(t.names[level.tier])}</h3>
        <span className="kicker">{t.gives}</span>
      </div>
      <ul>
        <li className="tier-perk">
          <PerkIcon icon="coffee" />
          <div>
            <strong>{level.multiplierPermille > 1000 ? t.multiplierLong(multiplierTimes(level.multiplierPermille, lang)) : t.baseMultiplier}</strong>
            {level.tier === "cafe" ? <span>{t.givesNothingYet}</span> : null}
          </div>
        </li>
        {perks.map((perk, index) => (
          <PerkRow key={`${perk.title ?? "secret"}-${index}`} perk={perk} tier={level.tier} current={current} index={index} />
        ))}
      </ul>
    </Glass>
  );
}

function PerkRow({ perk, tier, index }: { perk: TierPerkView; tier: Tier; current: Tier; index: number }) {
  const t = useCopy().tiers;
  if (perk.locked) {
    return (
      <li className="tier-perk tier-perk-secret" data-locked="1" data-testid={`tier-perk-${tier}-${index}`}>
        <PerkIcon icon="surprise" locked />
        <div>
          <strong>{t.secretTitle}</strong>
          <span>{t.secretLocked(t.names[tier])}</span>
        </div>
      </li>
    );
  }
  return (
    <li className={perk.secret ? "tier-perk tier-perk-secret" : "tier-perk"} data-testid={`tier-perk-${tier}-${index}`}>
      <PerkIcon icon={perk.icon} />
      <div>
        <strong>
          {perk.title}
          {perk.secret ? <em className="tier-secret-badge">{t.secretBadge}</em> : null}
        </strong>
        {perk.body ? <span>{perk.body}</span> : null}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ */

type ChartMode = "visits" | "spend";

/** Six months of visits or spend as bars, against the next card's monthly pace (dashed). Inline SVG, no library. */
function TierChartCard({ tier }: { tier: MemberTierView }) {
  const copy = useCopy();
  const t = copy.tiers;
  const { money } = useLocale();
  const [mode, setMode] = useState<ChartMode>("visits");
  const [table, setTable] = useState(false);
  const chart = useMemo(() => tierChart(tier, copy.months), [tier, copy.months]);
  const nextName = tier.next ? t.names[tier.next.tier] : null;

  const W = 340;
  const H = 188;
  const top = 22;
  const bottom = 30;
  const left = 8;
  const right = 8;
  const plotH = H - top - bottom;
  const max = mode === "visits" ? chart.maxVisits : chart.maxSpend;
  const pace = mode === "visits" ? chart.paceVisits : chart.paceSpend;
  const slot = (W - left - right) / Math.max(1, chart.months.length);
  const barW = Math.min(30, slot * 0.52);
  const y = (value: number) => top + plotH - (Math.max(0, value) / max) * plotH;
  const short = (value: number) => (mode === "visits" ? String(value) : value >= 1_000_000 ? `${(value / 1_000_000).toLocaleString("es-CO", { maximumFractionDigits: 1 })} M` : value >= 1000 ? `${Math.round(value / 1000)} mil` : String(value));
  const summary = chart.months.map((month) => `${month.label}: ${mode === "visits" ? month.visits : money(month.spendCop)}`).join(", ");

  return (
    <section className="tier-section" data-testid="tier-chart">
      <h2 className="tier-h2 serif">{t.chartTitle}</h2>
      <p className="tier-muted">{nextName ? t.chartLead(nextName) : t.chartLeadTop}</p>
      <Glass flat className="tier-chart">
        <Segments
          items={[
            { id: "visits", label: t.chartVisits },
            { id: "spend", label: t.chartSpend },
          ]}
          value={mode}
          onChange={setMode}
          label={t.chartTitle}
          testId="tier-chart-mode"
        />
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${t.chartTitle}. ${summary}`} className="tier-chart-svg" data-testid="tier-chart-svg">
          {[0.5, 1].map((share) => (
            <line key={share} x1={left} x2={W - right} y1={y(max * share)} y2={y(max * share)} className="tier-chart-grid" />
          ))}
          <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} className="tier-chart-axis" />
          {chart.months.map((month, index) => {
            const value = mode === "visits" ? month.visits : month.spendCop;
            const cx = left + slot * index + slot / 2;
            const above = pace !== null && value >= pace;
            const last = index === chart.months.length - 1;
            return (
              <g key={month.month}>
                <rect x={cx - barW / 2} y={y(value)} width={barW} height={Math.max(0, y(0) - y(value))} rx={Math.min(7, barW / 3)} className={above ? "tier-chart-bar above" : last ? "tier-chart-bar now" : "tier-chart-bar"} />
                {value > 0 ? (
                  <text x={cx} y={y(value) - 6} textAnchor="middle" className="tier-chart-value">
                    {short(value)}
                  </text>
                ) : null}
                <text x={cx} y={H - 10} textAnchor="middle" className={last ? "tier-chart-label now" : "tier-chart-label"}>
                  {month.label}
                </text>
              </g>
            );
          })}
          {pace !== null ? (
            <g data-testid="tier-chart-pace">
              <line x1={left} x2={W - right} y1={y(pace)} y2={y(pace)} className="tier-chart-pace" data-tier={tier.next?.tier} />
              <text x={W - right} y={y(pace) - 6} textAnchor="end" className="tier-chart-pace-label">
                {`${t.chartPace(nextName ?? "")} · ${short(Math.round(pace * 10) / 10)} ${t.perMonth}`}
              </text>
            </g>
          ) : null}
        </svg>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Press quiet type="button" className="chip tier-table-toggle" onClick={() => setTable((open) => !open)} aria-expanded={table} data-testid="tier-chart-table-toggle">
            {table ? t.hideTable : t.seeTable}
          </Press>
        </div>
        {table ? (
          <table className="tier-table" data-testid="tier-chart-table">
            <thead>
              <tr>
                <th scope="col">{t.month}</th>
                <th scope="col">{t.chartVisits}</th>
                <th scope="col">{t.chartSpend}</th>
              </tr>
            </thead>
            <tbody>
              {chart.months.map((month) => (
                <tr key={month.month}>
                  <th scope="row">{`${month.label} ${month.month.slice(0, 4)}`}</th>
                  <td>{month.visits}</td>
                  <td>{money(month.spendCop)}</td>
                </tr>
              ))}
              {chart.paceVisits !== null && chart.paceSpend !== null ? (
                <tr className="tier-table-pace">
                  <th scope="row">{t.chartPace(nextName ?? "")}</th>
                  <td>{chart.paceVisits.toLocaleString("es-CO")}</td>
                  <td>{money(chart.paceSpend)}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        ) : null}
      </Glass>
    </section>
  );
}

/* ------------------------------------------------------------------ */

/** Development only (`/dev/tarjetas`): the four cards, front and back, side by side, for the owner. */
export function TierPreviewScreen() {
  const t = useCopy().tiers;
  const [flipped, setFlipped] = useState<Record<Tier, boolean>>({ cafe: false, plata: false, oro: false, negra: false });
  const seals: Record<Tier, number> = { cafe: 3, plata: 6, oro: 8, negra: 10 };
  return (
    <div className="tier-preview" data-testid="tier-preview">
      <header>
        <div className="kicker">{t.kicker}</div>
        <h1 className="serif">{t.preview}</h1>
        <p>{t.previewNote}</p>
      </header>
      <div className="tier-preview-grid">
        {TIERS.map((tier) => (
          <div key={tier} className="tier-preview-col" data-testid={`tier-preview-${tier}`}>
            <div className="kicker">{t.card(t.names[tier])}</div>
            <TierCardFace tier={tier} side="front" seals={seals[tier]} testId={`preview-${tier}-front`} />
            <TierCardFace tier={tier} side="back" name={t.sampleName} cedulaMasked="•••• 4409" cerezas={tier === "negra" ? 12840 : tier === "oro" ? 4210 : tier === "plata" ? 1385 : 170} memberSince="2026-11-27T15:00:00.000Z" testId={`preview-${tier}-back`} />
            <div className="tier-preview-flip">
              <TierCard
                tier={tier}
                seals={seals[tier]}
                name={t.sampleName}
                cedulaMasked="•••• 4409"
                cerezas={1385}
                memberSince="2026-11-27T15:00:00.000Z"
                side={flipped[tier] ? "back" : "front"}
                onSideChange={(side) => setFlipped((current) => ({ ...current, [tier]: side === "back" }))}
                testId={`preview-${tier}-flip`}
              />
            </div>
            <div className="tier-preview-home" data-testid={`preview-${tier}-home`}>
              <MemberCard name={t.sampleName} code="•••• 4409" points={1385} memberSince="27 nov 2026" label={t.names[tier]} stamps={seals[tier]} flipped={false} onFlip={() => undefined} onOpenQr={() => undefined} tier={tier} />
            </div>
            <div className="tier-preview-minis">
              <TierCardFace tier={tier} side="front" size="mini" seals={seals[tier]} testId={`preview-${tier}-mini`} />
              <TierCardFace tier={tier} side="front" size="mini" locked testId={`preview-${tier}-mini-locked`} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
