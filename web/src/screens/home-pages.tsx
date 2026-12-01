import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import type { RedemptionView, RewardView, UsualItemView } from "@/src/contract/api";
import { pointsStillNeeded } from "@/src/data/program";

import { clockTime } from "../core/account";
import { haptics } from "../core/haptics";
import { sealCollection } from "../core/seals";
import { resolveUsuals, type Usual } from "../core/usuals";
import { visualFor } from "../core/visuals";
import { multiplierTimes, progressLine } from "../core/tier";
import { useCopy, useLocale } from "../i18n";
import { Roast } from "../motion/roast";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { api, useFlag } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Ring } from "../ui/ring";
import { Screen } from "../ui/screen";
import { Stamps } from "../ui/stamps";
import { CounterSheet } from "./counter-sheet";
import { MemberCard, QuickActions } from "./home-card";
import { HistorySection } from "./home-history";
import { RedeemedSheet } from "./redeemed-sheet";
import "./home.css";

/**
 * The pages Home opens from its three buttons: «Mi Brújula» (the card, its QR and the seals),
 * «Premios» and «Historial». Each is its own page under `/home`, with a way back to «Para ti».
 */

/** A page opened from Home: the way back to «Para ti», the title, and the page. */
function HomePage({ testId, title, note, children, below }: { testId: string; title: string; note?: string; children: ReactNode; /** Sheets and overlays, outside the scroll. */ below?: ReactNode }) {
  const copy = useCopy();
  const navigate = useNavigate();
  return (
    <Screen direction="right" testId={testId}>
      <div className="scroll with-tabs">
        <div className="pad pad-top">
          <Press quiet className="home-back" onClick={() => navigate("/home")} data-testid="home-back">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14.5 5.5 8 12l6.5 6.5" />
            </svg>
            {copy.homeSections.tabs.forYou}
          </Press>
          <h1 className="serif" style={{ fontSize: 32, margin: "14px 0 0", lineHeight: 1.05 }}>{title}</h1>
          {note ? <div style={{ fontSize: 13, color: "var(--smoke)", margin: "6px 0 0", lineHeight: 1.45 }}>{note}</div> : null}
        </div>
        <div className="pad" style={{ paddingTop: 16, paddingBottom: "calc(var(--sab) + 120px)" }}>
          {children}
        </div>
      </div>
      {below}
    </Screen>
  );
}

/** The roast that pours over the screen when a purchase lands or the card goes up a level. */
export function RoastFlash() {
  const copy = useCopy();
  const { account, flash } = useAccount();
  return (
    <AnimatePresence>
      {flash && account ? (
        <motion.div key={flash.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ position: "absolute", inset: 0, zIndex: 50, background: "rgba(27,22,18,0.92)", display: "grid", placeItems: "center" }} data-testid="roast-flash">
          <Roast compact duration={flash.kind === "level" ? 2.2 : 1.4} line={flash.kind === "level" ? (account.tier ? copy.tiers.upNote(copy.tiers.names[account.tier.current]) : copy.notes.levelUp(copy.levels[account.earnedLevel].name)) : copy.cups.pour} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** The code for the counter and the receipt of a reward handed over, on a page that can show the code. */
function CounterSheets({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { account, receipt, closeReceipt } = useAccount();
  return (
    <>
      <CounterSheet open={open} onClose={onClose} />
      <RedeemedSheet receipt={receipt} balance={account?.points ?? 0} onClose={closeReceipt} />
      <RoastFlash />
    </>
  );
}

/** The counter registered something or handed a reward over: the code has done its work. */
function useCounterOpen() {
  const { celebration } = useAccount();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (celebration > 0) setOpen(false);
  }, [celebration]);
  return [open, setOpen] as const;
}

/* ---------- «Mi Brújula» ---------- */

/** The card, bank-style (a clean front with ten seals; the balance and the code on its back), what is done with it, and the logbook. */
export function MyBrujulaScreen() {
  const copy = useCopy();
  const { date, money, lang } = useLocale();
  const navigate = useNavigate();
  const { account } = useAccount();
  const [flipped, setFlipped] = useState(false);
  const [counterOpen, setCounterOpen] = useCounterOpen();
  if (!account) return null;

  const tier = account.tier?.current ?? "cafe";
  const tierLine = account.tier ? progressLine(account.tier, copy.tiers, money, copy.months) : null;
  const seals = sealCollection(account.stamps);

  /** «Mostrar QR»: the card turns over to its code; once it shows, the code opens full screen for the reader. */
  const showQr = () => {
    haptics.select();
    if (flipped) setCounterOpen(true);
    else setFlipped(true);
  };

  return (
    <HomePage testId="my-brujula" title={copy.homeSections.tabs.card} below={<CounterSheets open={counterOpen} onClose={() => setCounterOpen(false)} />}>
      <div className="home-top" data-testid="my-card">
        <MemberCard
          name={account.name}
          code={account.cedulaMasked}
          points={account.points}
          memberSince={date(account.createdAt)}
          label={copy.tiers.names[tier]}
          tier={tier}
          stamps={account.stamps}
          flipped={flipped}
          onFlip={setFlipped}
          onOpenQr={() => setCounterOpen(true)}
        />
        <QuickActions
          balanceShown={flipped}
          onQr={showQr}
          onBalance={() => {
            haptics.select();
            setFlipped((shown) => !shown);
          }}
          onLevels={() => navigate("/tarjeta")}
        />
        {/* the card's compact progress line, to «Tu tarjeta» */}
        <div className="home-tier-slot" data-testid="home-tier-slot">
          {tierLine ? (
            <Press quiet type="button" className="home-tier-line" data-tier={tier} onClick={() => navigate("/tarjeta")} data-testid="home-tier-line">
              <span className="home-tier-dot" aria-hidden="true" />
              <span className="grow">{tierLine}</span>
              <span className="home-tier-go" aria-hidden="true">›</span>
            </Press>
          ) : null}
        </div>
      </div>

      {/* the logbook: the card, what it multiplies and the stamps so far */}
      <div style={{ marginTop: 26 }} data-testid="logbook">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h3 className="serif" style={{ fontSize: 22, margin: 0 }}>{copy.home.logbookTitle}</h3>
          <span style={{ fontSize: 13, color: "var(--roast)" }} data-testid="logbook-next">
            {copy.tiers.seals(seals.filled)}
          </span>
        </div>
        <Press quiet type="button" onClick={() => navigate("/tarjeta")} style={{ display: "block", textAlign: "left", fontSize: 14, fontWeight: 500, marginTop: 6, padding: 0, background: "none", border: 0, color: "inherit", cursor: "pointer" }} data-testid="logbook-tier">
          {copy.tiers.card(copy.tiers.names[tier])} · <span style={{ fontWeight: 400, color: "var(--smoke)" }}>{copy.tiers.multiplier(multiplierTimes(account.tier?.multiplierPermille ?? 1000, lang))}</span>
        </Press>
        <div style={{ fontSize: 13, color: "var(--smoke)", margin: "6px 0 0", lineHeight: 1.45 }}>{copy.home.logbookNote}</div>
        {account.stampLog.length > 0 ? (
          <div className="logbook-chips" data-testid="logbook-recent">
            {account.stampLog.map((stamp) => (
              <span key={stamp.key} className="logbook-chip">
                <Stamps stamps={1} total={1} size={20} label={stamp.label} testId={`logbook-seal-${stamp.key}`} />
                {stamp.label}
              </span>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 10 }} data-testid="logbook-recent">{copy.logbook.empty}</div>
        )}
      </div>
    </HomePage>
  );
}

/* ---------- «Premios» ---------- */

/** The rewards: the next one, the ones in reach and the later ones; a reward waiting at the counter; the prepaid balance. */
export function RewardsScreen() {
  const copy = useCopy();
  const { date, money, market } = useLocale();
  const navigate = useNavigate();
  const { account, redeem, cancelRedemption } = useAccount();
  const walletOn = useFlag("wallet");
  const [working, setWorking] = useState<string | null>(null);
  const [counterOpen, setCounterOpen] = useCounterOpen();
  if (!account) return null;

  const balance = account.points;
  const next = [...account.rewards].sort((a, b) => a.cost - b.cost).find((reward) => reward.cost > account.points);
  const progress = next ? Math.min(1, balance / next.cost) : 1;
  // the reward that is waiting at the counter has its own card: it is not offered again under it
  const offeredRewards = account.rewards.filter((reward) => reward.id !== account.activeRedemption?.rewardId);
  const affordable = offeredRewards.filter((reward) => account.points >= reward.cost);
  const later = offeredRewards.filter((reward) => account.points < reward.cost);
  const funds = account.balance ?? 0;
  const held = account.activeRedemption;
  const frozenAt = account.redemptionsFrozenUntil;
  const frozenUntil = frozenAt && Date.parse(frozenAt) > Date.now() ? `${date(frozenAt)}, ${clockTime(frozenAt, market.locale)}` : null;

  const onRedeem = async (reward: RewardView) => {
    if (working) return;
    haptics.select();
    setWorking(reward.id);
    await redeem(reward.id);
    setWorking(null);
  };

  const onCancel = async () => {
    if (working) return;
    setWorking("cancel");
    await cancelRedemption();
    setWorking(null);
  };

  return (
    <HomePage testId="rewards-page" title={copy.homeSections.rewardsTitle} note={copy.home.redeemNote} below={<CounterSheets open={counterOpen} onClose={() => setCounterOpen(false)} />}>
      <div data-testid="rewards">
        {/* a reward waiting at the counter: it stays in sight until it is handed over */}
        <AnimatePresence initial={false}>
          {held ? (
            <motion.div key={held.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginBottom: 14 }}>
              <HeldReward redemption={held} until={clockTime(held.expiresAt, market.locale)} busy={working === "cancel"} onShow={() => setCounterOpen(true)} onCancel={() => void onCancel()} />
            </motion.div>
          ) : null}
        </AnimatePresence>

        <Glass flat className="next-reward">
          <Ring progress={progress} size={78} stroke={6}>
            <div style={{ textAlign: "center" }}>
              <div className="serif" style={{ fontSize: 20, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{Math.round(progress * 100)}%</div>
            </div>
          </Ring>
          <div className="grow">
            <div className="kicker" style={{ color: "var(--roast)" }}>{copy.homeSections.nextKicker}</div>
            <div style={{ fontSize: 14, color: "var(--ink)", lineHeight: 1.35, marginTop: 3 }} data-testid="next-reward">
              {next ? copy.home.nextReward(copy.rewards[next.id].name, pointsStillNeeded(balance, next.cost)) : copy.home.allRewardsInReach}
            </div>
            <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 4 }}>{copy.casa.ratio}</div>
          </div>
        </Glass>

        {account.nudges.includes("show_cedula_at_counter") ? (
          <div style={{ fontSize: 13, color: "var(--roast)", margin: "12px 0 0", lineHeight: 1.4 }} data-testid="redeem-needs-id">{copy.redeem.needsId}</div>
        ) : null}
        {/* after a reset at the counter: said once for the whole list, also while no reward is in reach yet */}
        {frozenUntil ? (
          <div style={{ fontSize: 13, color: "var(--roast)", margin: "12px 0 0", lineHeight: 1.4 }} data-testid="redeem-frozen">{copy.redeem.frozenUntil(frozenUntil)}</div>
        ) : null}

        {affordable.length > 0 ? <div className="kicker" style={{ color: "var(--roast)", marginTop: 16 }}>{copy.home.canRedeemNow}</div> : null}
        {affordable.map((reward) => (
          <RewardRow key={reward.id} reward={reward} points={balance} busy={working === reward.id} frozenUntil={frozenUntil} onRedeem={() => void onRedeem(reward)} />
        ))}
        {later.length > 0 ? <div className="kicker" style={{ marginTop: 16 }}>{copy.home.later}</div> : null}
        {later.map((reward) => (
          <RewardRow key={reward.id} reward={reward} points={balance} busy={false} frozenUntil={frozenUntil} onRedeem={() => void onRedeem(reward)} />
        ))}
        <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 10 }} data-testid="no-expiry">{copy.home.noExpiry}</div>

        {/* the prepaid balance, once the house switches it on */}
        {walletOn ? (
          <Press quiet onClick={() => navigate("/wallet")} data-testid="open-wallet" style={{ display: "block", width: "100%", textAlign: "left", marginTop: 18 }}>
            <Glass flat style={{ padding: 14, background: "rgba(122,67,40,0.08)", display: "flex", alignItems: "center", gap: 14 }}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--roast)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="6" width="18" height="13" rx="3" /><path d="M3 10h18M16 15h2" /></svg>
              <div className="grow">
                <div style={{ fontWeight: 500, fontSize: 15 }}>{copy.wallet.title}</div>
                <div style={{ fontSize: 12, color: "var(--smoke)" }}>{funds > 0 ? copy.wallet.homeNote : copy.wallet.homeEmpty}</div>
              </div>
              <div className="serif" style={{ fontSize: 20, color: "var(--roast)", fontVariantNumeric: "tabular-nums" }} data-testid="home-wallet-balance">{funds > 0 ? money(funds) : copy.wallet.topUp}</div>
            </Glass>
          </Press>
        ) : null}
      </div>
    </HomePage>
  );
}

/* ---------- «Historial» ---------- */

/** Every purchase registered at the counter and the cerezas it added, grouped by day. */
export function HistoryScreen() {
  const copy = useCopy();
  const { account, loadOlderMovements } = useAccount();
  if (!account) return null;
  return (
    <HomePage testId="history-page" title={copy.homeSections.historyTitle} note={copy.homeSections.historyNote}>
      <HistorySection account={account} loadOlder={loadOlderMovements} heading={false} />
    </HomePage>
  );
}

/* ---------- «Lo de siempre» ---------- */

type UsualsLoad = { status: "loading" } | { status: "ready"; items: UsualItemView[] } | { status: "error" };

/** The member's usuals from the house (`GET /me/usuals`), on the menu of the city. `attempt` asks again. */
export function useUsuals(memberId: string | null, attempt = 0): { load: UsualsLoad; usuals: Usual[] } {
  const catalog = useCatalog();
  const [load, setLoad] = useState<UsualsLoad>({ status: "loading" });
  useEffect(() => {
    if (!memberId) return;
    const controller = new AbortController();
    setLoad((current) => (current.status === "ready" ? current : { status: "loading" }));
    void api.call("me.usuals", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setLoad(result.ok ? { status: "ready", items: result.data.items } : { status: "error" });
    });
    return () => controller.abort();
  }, [memberId, attempt]);
  const usuals = useMemo(() => (load.status === "ready" ? resolveUsuals(load.items, catalog.items) : []), [load, catalog]);
  return { load, usuals };
}

/** What the member orders most from the app and looks at most: each one a tap from the order. */
export function UsualsScreen() {
  const copy = useCopy();
  const { money } = useLocale();
  const navigate = useNavigate();
  const { account, dispatch, track } = useAccount();
  const [attempt, setAttempt] = useState(0);
  const { load, usuals } = useUsuals(account?.id ?? null, attempt);
  if (!account) return null;
  const u = copy.homeSections.usuals;

  return (
    <HomePage testId="usuals-page" title={u.title} note={u.note}>
      {load.status === "loading" ? (
        <p style={{ color: "var(--smoke)", fontSize: 14 }} data-testid="usuals-loading">…</p>
      ) : load.status === "error" ? (
        <Glass flat style={{ padding: 16 }} data-testid="usuals-error">
          <div style={{ fontSize: 14 }}>{u.failed}</div>
          <Press className="ghost-button" style={{ marginTop: 12 }} onClick={() => setAttempt((n) => n + 1)} data-testid="usuals-retry">{u.retry}</Press>
        </Glass>
      ) : usuals.length === 0 ? (
        <Glass flat style={{ padding: 18 }} data-testid="usuals-empty">
          <div className="serif" style={{ fontSize: 21 }}>{u.emptyTitle}</div>
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 6, lineHeight: 1.45 }}>{u.emptyBody}</div>
          <Press className="ink-button" style={{ marginTop: 14 }} onClick={() => navigate("/menu")} data-testid="usuals-menu">{copy.casa.openMenu}</Press>
        </Glass>
      ) : (
        <div className="usuals" data-testid="usuals">
          {usuals.map(({ item, ordered }) => {
            const visual = visualFor(item);
            const inOrder = account.order.find((line) => line.itemId === item.id)?.quantity ?? 0;
            return (
              <div key={item.id} className="usual-row" data-testid={`usual-${item.id}`}>
                <Press
                  quiet
                  className="usual-open"
                  onClick={() => {
                    track({ type: "pick_tap", itemId: item.id, surface: "/home/lo-de-siempre", section: "usuals" });
                    navigate(`/item/${item.id}`);
                  }}
                  data-testid={`usual-open-${item.id}`}
                >
                  <span className="usual-thumb" aria-hidden="true">
                    <img src={visual.kind === "photo" ? visual.photo.src : visual.src} alt="" loading="lazy" />
                  </span>
                  <span className="grow" style={{ minWidth: 0 }}>
                    <span className="serif usual-name">{item.name}</span>
                    <span className="usual-meta">{ordered > 0 ? u.ordered(ordered) : u.looked}</span>
                    <span className="usual-price">{item.price > 0 ? money(item.price) : copy.menu.askAtBar}</span>
                  </span>
                </Press>
                <motion.button
                  className={inOrder ? "usual-add on" : "usual-add"}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    haptics.select();
                    dispatch({ type: "addToTable", itemId: item.id });
                  }}
                  aria-label={u.add(item.name)}
                  data-testid={`usual-add-${item.id}`}
                >
                  {inOrder ? inOrder : "+"}
                </motion.button>
              </div>
            );
          })}
        </div>
      )}
    </HomePage>
  );
}

/* ---------- shared rows ---------- */

/** The reward that is waiting at the counter: what it is, until when, how to show it and how to give it up. */
export function HeldReward({ redemption, until, busy, onShow, onCancel }: { redemption: RedemptionView; until: string; busy: boolean; onShow: () => void; onCancel: () => void }) {
  const copy = useCopy();
  return (
    <Glass flat style={{ padding: 16, background: "rgba(122,67,40,0.08)" }} data-testid="held-reward">
      <div className="kicker" style={{ color: "var(--roast)" }}>{copy.redeem.heldKicker}</div>
      <div className="serif" style={{ fontSize: 24, marginTop: 4, lineHeight: 1.1 }} data-testid="held-name">{copy.rewards[redemption.rewardId].name}</div>
      <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 6, lineHeight: 1.4 }}>{copy.redeem.heldLead(until)}</div>
      <div className="row" style={{ marginTop: 12, gap: 8 }}>
        <Press className="ink-button" style={{ minHeight: 44, flex: 1 }} onClick={onShow} data-testid="held-show">{copy.redeem.show}</Press>
        <Press quiet onClick={onCancel} disabled={busy} style={{ color: "var(--roast)", padding: "0 10px", fontSize: 14, fontWeight: 500 }} data-testid="held-cancel">
          {busy ? copy.redeem.working : copy.redeem.cancel}
        </Press>
      </div>
    </Glass>
  );
}

/**
 * One reward. The server says whether it can be asked for and, if not, why; the row says it in
 * a sentence: not enough cerezas yet, the cedula still has to be seen at the counter, redemptions
 * are resting after a password reset, another reward is already waiting.
 */
function RewardRow({ reward, points, busy, frozenUntil, onRedeem }: { reward: RewardView; points: number; busy: boolean; frozenUntil: string | null; onRedeem: () => void }) {
  const copy = useCopy();
  const missing = pointsStillNeeded(points, reward.cost);
  const short = missing > 0;
  const why =
    reward.available || short || reward.blockedBy === null || reward.blockedBy === "insufficient"
      ? null
      : reward.blockedBy === "verification_required"
        ? reward.requiredLevel >= 2
          ? copy.redeem.later
          : copy.redeem.needsIdShort
        : reward.blockedBy === "redemptions_frozen"
          ? frozenUntil
            ? null // the list already says until when
            : copy.redeem.frozen
          : reward.blockedBy === "hold_active"
            ? copy.redeem.holdActive
            : copy.redeem.off;
  return (
    <div className="row" style={{ padding: "12px 0", borderTop: "1px solid var(--line)" }} data-testid={`reward-${reward.id}`}>
      <div className="grow">
        <div className="serif" style={{ fontSize: 19 }}>{copy.rewards[reward.id].name}</div>
        <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 2 }}>{copy.home.rewardMeta(reward.cost, copy.rewards[reward.id].note)}</div>
        {short ? <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 2 }}>{copy.home.missingPoints(missing)}</div> : null}
        {why ? <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 2, lineHeight: 1.35 }} data-testid={`reward-${reward.id}-why`}>{why}</div> : null}
      </div>
      {short ? (
        <Ring progress={1 - missing / reward.cost} size={40} stroke={4} />
      ) : reward.available ? (
        <Press onClick={onRedeem} disabled={busy} data-testid={`redeem-${reward.id}`} style={{ background: "var(--action)", color: "#fff", borderRadius: 999, padding: "9px 16px", fontSize: 14, fontWeight: 500, opacity: busy ? 0.6 : 1 }}>
          {busy ? copy.redeem.working : copy.home.redeem}
        </Press>
      ) : null}
    </div>
  );
}
