import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";

import type { RedemptionView, RewardView, UsualItemView } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";
import type { StampFamily } from "@/src/data/rules";
import { pointsStillNeeded } from "@/src/data/program";

import { cardCode, clockTime, type Stamp } from "../core/account";
import { haptics } from "../core/haptics";
import { PRODUCT_IMAGES } from "../core/photos";
import { roadFill, stopAt } from "../core/reward-road";
import { SEALS_PER_COLLECTION, sealCollection } from "../core/seals";
import { resolveUsuals, type Usual } from "../core/usuals";
import { visualFor } from "../core/visuals";
import { progressLine } from "../core/tier";
import { useCopy, useLocale } from "../i18n";
import { Roast } from "../motion/roast";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { api, useFlag } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { Stamps } from "../ui/stamps";
import { CounterSheet } from "./counter-sheet";
import { MemberCard, QuickActions } from "./home-card";
import { HistorySection } from "./home-history";
import { RedeemedSheet } from "./redeemed-sheet";
import "./home.css";
import { addApplePassInApp, native, nativeCan, toNative } from "../native/bridge";

/**
 * The pages Home opens from its three buttons: «Mi Brújula» (the card, its QR and the seals),
 * «Premios» and «Historial». Each is its own page under `/home`, with a way back to «Para ti».
 */

/** A page opened from Home: the way back to «Para ti», the title, and the page. */
export function HomePage({ testId, title, note, children, below }: { testId: string; title: string; note?: string; children: ReactNode; /** Sheets and overlays, outside the scroll. */ below?: ReactNode }) {
  const copy = useCopy();
  const navigate = useNavigate();
  return (
    <Screen direction="right" testId={testId}>
      <div className="scroll" style={{ paddingBottom: "calc(var(--sab) + 24px)" }}>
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
  const { date, money } = useLocale();
  const navigate = useNavigate();
  const { account } = useAccount();
  const [flipped, setFlipped] = useState(false);
  const [counterOpen, setCounterOpen] = useCounterOpen();
  const [params, setParams] = useSearchParams();
  const walletOn = useFlag("wallet");

  // `?qr=1`: opened from the card on the phone's home screen, straight to the code for the counter
  useEffect(() => {
    if (params.get("qr") !== "1") return;
    setFlipped(true);
    setCounterOpen(true);
    setParams((next) => {
      next.delete("qr");
      return next;
    }, { replace: true });
  }, [params, setParams, setCounterOpen]);

  if (!account) return null;

  // one card for everyone (15-Dec): Café, whatever the server computed; Plata, Oro and Negra wait for their day
  const tiersOn = false;
  const tier = tiersOn ? (account.tier?.current ?? "cafe") : "cafe";
  const tierLine = account.tier ? progressLine(account.tier, copy.tiers, money, copy.months) : null;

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
          code={cardCode(account)}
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
        />
        {/* the second row, only while the prepaid balance is on: «Recargar», and two more on their way */}
        {walletOn ? (
        <div className="quick-actions card-actions-2" role="group" aria-label={copy.topup.button} data-testid="card-actions-2">
          <Press className="quick-action" onClick={() => navigate("/home/recargar")} data-testid="card-go-topup">
            <span className="quick-action-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2.8" y="6" width="18.4" height="13" rx="2.6" />
                <path d="M2.8 10h18.4M16 15h2.2" />
                <path d="M12 2.5v4.5M9.8 4.6 12 2.5l2.2 2.1" />
              </svg>
            </span>
            <span className="quick-action-label">{copy.topup.button}</span>
          </Press>
          {nativeCan("card-widget-pin") ? (
            // the app for Android: the card on the phone's home screen, through the system's own dialog
            <Press className="quick-action" onClick={() => toNative({ type: "card-widget-pin" })} aria-label={copy.nativeShell.widgetAdd} data-testid="card-widget-pin">
              <span className="quick-action-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="6" y="2.5" width="12" height="19" rx="2.6" />
                  <rect x="8.4" y="6.2" width="7.2" height="4.6" rx="1" />
                  <path d="M10.6 18.3h2.8" />
                </svg>
              </span>
              <span className="quick-action-label">{copy.nativeShell.widgetAddShort}</span>
            </Press>
          ) : (
            <Press className="quick-action locked" disabled aria-disabled="true" aria-label={`${copy.topup.soon} · ${copy.topup.soonHint}`} data-testid="card-soon-1">
              <span className="quick-action-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5.5" y="10.5" width="13" height="9.5" rx="2.4" />
                  <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
                </svg>
              </span>
              <span className="quick-action-label">{copy.topup.soon}</span>
            </Press>
          )}
          <Press className="quick-action locked" disabled aria-disabled="true" aria-label={`${copy.topup.soon} · ${copy.topup.soonHint}`} data-testid="card-soon-2">
            <span className="quick-action-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="5.5" y="10.5" width="13" height="9.5" rx="2.4" />
                <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
              </svg>
            </span>
            <span className="quick-action-label">{copy.topup.soon}</span>
          </Press>
        </div>
        ) : null}
        {/* the card's compact progress line, to «Tu tarjeta»: only while the four cards are on (one card, 15-Dec) */}
        <div className="home-tier-slot" data-testid="home-tier-slot">
          {tierLine && tiersOn ? (
            <Press quiet type="button" className="home-tier-line" data-tier={tier} onClick={() => navigate("/tarjeta")} data-testid="home-tier-line">
              <span className="home-tier-dot" aria-hidden="true" />
              <span className="grow">{tierLine}</span>
              <span className="home-tier-go" aria-hidden="true">›</span>
            </Press>
          ) : null}
        </div>
      </div>

      {/* the card in the phone's wallet */}
      <WalletPasses />

      {/* the logbook, as a page of a passport */}
      <Logbook stamps={account.stamps} log={account.stampLog} />
    </HomePage>
  );
}

/* ---------- the card in Apple Wallet and Google Wallet ---------- */

/** Which wallet the phone has: Apple's on iPhone and iPad, Google's on Android, both elsewhere. */
function walletsFor(userAgent: string): ("apple" | "google")[] {
  // inside the app the shell says which phone it is
  if (native) return native.platform === "ios" ? ["apple"] : ["google"];
  if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && navigator.maxTouchPoints > 1)) return ["apple"];
  if (/Android/i.test(userAgent)) return ["google"];
  return ["apple", "google"];
}

/**
 * «Lleva tu tarjeta en el Wallet»: the card as an Apple Wallet pass or a Google Wallet loyalty card.
 * The server says which it can issue (`passes.get`); while neither is configured, or the
 * `wallet_passes` flag is off, the buttons wait with «Próximamente». Before launch the two buttons
 * must be the official badges (Apple's «Add to Apple Wallet», Google's «Add to Google Wallet»).
 */
function WalletPasses() {
  const copy = useCopy();
  const p = copy.passes;
  const [available, setAvailable] = useState<{ apple: boolean; google: boolean } | null>(null);
  const [busy, setBusy] = useState<"apple" | "google" | null>(null);
  const [problem, setProblem] = useState(false);
  const wallets = useMemo(() => walletsFor(navigator.userAgent), []);

  useEffect(() => {
    const controller = new AbortController();
    void api.call("passes.get", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setAvailable(result.ok ? { apple: result.data.passes.apple.available, google: result.data.passes.google.available } : { apple: false, google: false });
    });
    return () => controller.abort();
  }, []);

  const open = async (wallet: "apple" | "google") => {
    haptics.select();
    setProblem(false);
    if (wallet === "apple") {
      if (nativeCan("apple-wallet")) {
        // inside the app: the page fetches the pass with its cookie and the app shows Apple's sheet
        setBusy("apple");
        try {
          await addApplePassInApp("/api/v1/me/passes/apple");
        } catch {
          setProblem(true);
        } finally {
          setBusy(null);
        }
        return;
      }
      // the signed .pkpass, straight from the API with the member's cookie: Safari offers «Add to Apple Wallet»
      window.location.assign("/api/v1/me/passes/apple");
      return;
    }
    setBusy("google");
    const result = await api.call("passes.google");
    setBusy(null);
    if (result.ok) window.location.assign(result.data.url);
    else setProblem(true);
  };

  const any = !!available && (available.apple || available.google);
  return (
    <section className="wp" data-testid="wallet-passes">
      <div className="wp-head">
        <span className="wp-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <path d="M3 9.5h18M15.5 14.5h2.5" />
          </svg>
        </span>
        <div>
          <div className="wp-title">{p.title}</div>
          <div className="wp-lead">{p.lead}</div>
        </div>
      </div>
      <div className="wp-buttons">
        {wallets.map((wallet) => {
          const on = !!available?.[wallet];
          return (
            <Press key={wallet} className={on ? "wp-button" : "wp-button off"} disabled={!on || busy !== null} onClick={() => void open(wallet)} data-testid={`wallet-pass-${wallet}`} data-available={on ? "1" : "0"}>
              <span className="wp-button-mark" aria-hidden="true">{wallet === "apple" ? "" : "G"}</span>
              {busy === wallet ? p.opening : wallet === "apple" ? p.apple : p.google}
            </Press>
          );
        })}
      </div>
      {available && !any ? <div className="wp-note" data-testid="wallet-passes-soon">{p.soon}</div> : null}
      {problem ? <div className="wp-note bad">{p.failed}</div> : null}
    </section>
  );
}

/* ---------- «La Bitácora» ---------- */

const FAMILY_ICONS: Record<Exclude<StampFamily, "welcome">, ReactNode> = {
  profile: <path d="M12 4c3.5 2.5 5 5.4 5 8.4A5 5 0 0 1 12 17.5a5 5 0 0 1-5-5.1C7 9.4 8.5 6.5 12 4ZM12 8.5c-1.2 1.8-1.2 4.6 0 7" />,
  method: <path d="M6 5h12l-4.2 6.5V16l-3.6 2.5v-7L6 5ZM9 8h6" />,
  place: <path d="M12 20s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10Zm0-7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />,
  home: <path d="M4.5 11 12 4.8l7.5 6.2M6.5 9.8V19h11V9.8M10 19v-4.5h4V19" />,
  learn: <path d="M3.5 9 12 5l8.5 4-8.5 4-8.5-4ZM7 10.8V15c1.6 1.4 3.3 2 5 2s3.4-.6 5-2v-4.2" />,
};

/**
 * «La Bitácora» as a page of a passport: the ten places of the collection shown, the stamps earned
 * in them (blue, with what they were and when), the next one waiting, and how a stamp is earned.
 * Display only: which first times count is the server's.
 */
function Logbook({ stamps, log }: { stamps: number; log: readonly Stamp[] }) {
  const copy = useCopy();
  const { market } = useLocale();
  const page = copy.logbook.page;
  const short = (iso: string) => new Date(iso).toLocaleDateString(market.locale, { day: "numeric", month: "short" }).replace(".", "");
  const seals = sealCollection(stamps);
  // the stamps of the collection shown: the newest `filled`, oldest first
  const shown = [...log].sort((a, b) => a.at.localeCompare(b.at)).slice(-seals.filled).slice(0, seals.filled);
  const missing = SEALS_PER_COLLECTION - seals.filled;
  // closed by default: the title, the count and the row of seals; a tap opens the page
  const [open, setOpen] = useState(false);
  return (
    <section className="lb" data-testid="logbook" data-open={open ? "1" : "0"}>
      <Press
        quiet
        className="lb-toggle"
        aria-expanded={open}
        aria-controls="logbook-page"
        onClick={() => {
          haptics.select();
          setOpen((value) => !value);
        }}
        data-testid="logbook-toggle"
      >
        <span className="lb-head">
          <span>
            <span className="serif lb-title">{copy.home.logbookTitle}</span>
            <span className="lb-subtitle">{page.subtitle}</span>
          </span>
          <span className="lb-head-side">
            <span className="lb-count" data-testid="logbook-next">{page.count(seals.filled, SEALS_PER_COLLECTION)}</span>
            <motion.span className="lb-chevron" aria-hidden="true" animate={{ rotate: open ? 180 : 0 }} transition={{ type: "spring", stiffness: 300, damping: 24 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 9.5 12 15.5 18 9.5" />
              </svg>
            </motion.span>
          </span>
        </span>
        {/* closed: the collection at a glance */}
        {!open ? (
          <span className="lb-peek" data-testid="logbook-peek">
            <Stamps stamps={seals.filled} total={SEALS_PER_COLLECTION} fluid label={page.count(seals.filled, SEALS_PER_COLLECTION)} testId="logbook-peek-seals" />
          </span>
        ) : null}
      </Press>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div key="page" id="logbook-page" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ type: "spring", stiffness: 220, damping: 28 }} style={{ overflow: "hidden" }}>
      <div className="lb-page" data-testid="logbook-recent">
        <div className="lb-page-head">
          <span>{page.collection(seals.collection)}</span>
          <span>{seals.complete ? page.complete : page.toComplete(missing)}</span>
        </div>
        <div className="lb-grid">
          {Array.from({ length: SEALS_PER_COLLECTION }, (_, index) => {
            const stamp = shown[index];
            if (stamp) {
              return (
                <div key={stamp.key} className="lb-slot" data-earned="1" data-testid={`logbook-slot-${index}`}>
                  <motion.span initial={{ scale: 0.6, rotate: -18, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: "spring", stiffness: 300, damping: 16, delay: 0.08 * index }} style={{ display: "block", lineHeight: 0 }}>
                    <Stamps stamps={1} total={1} size={44} label={stamp.label} testId={`logbook-seal-${stamp.key}`} />
                  </motion.span>
                  <span className="lb-slot-label">{stamp.label}</span>
                  <span className="lb-slot-date">{short(stamp.at)}</span>
                </div>
              );
            }
            const isNext = index === shown.length;
            return (
              <div key={`empty-${index}`} className="lb-slot" data-earned="0" data-next={isNext ? "1" : "0"} data-testid={`logbook-slot-${index}`}>
                <span className="lb-empty" aria-hidden="true">{isNext ? "+" : null}</span>
                <span className="lb-slot-label">{isNext ? page.next : ""}</span>
              </div>
            );
          })}
        </div>
        <div className="lb-bar" aria-hidden="true">
          <motion.div className="lb-bar-fill" initial={{ width: 0 }} animate={{ width: `${(seals.filled / SEALS_PER_COLLECTION) * 100}%` }} transition={{ type: "spring", stiffness: 70, damping: 18, delay: 0.2 }} />
        </div>
      </div>

      <div className="lb-how">
        <div className="kicker">{page.howTitle}</div>
        <div className="lb-how-note">{page.howNote}</div>
        <div className="lb-families">
          {(Object.keys(FAMILY_ICONS) as (keyof typeof FAMILY_ICONS)[]).map((family) => (
            <div key={family} className="lb-family">
              <span className="lb-family-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{FAMILY_ICONS[family]}</svg>
              </span>
              <span className="lb-family-name">{copy.logbook.families[family]}</span>
              <span className="lb-family-hint">{page.hints[family]}</span>
            </div>
          ))}
        </div>
        <div className="lb-fine">{page.fine}</div>
      </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

/* ---------- «Premios» ---------- */

/** The picture of each reward: the cup of the house (two of them for an invitation), the bag of PAZ. */
function rewardPicture(id: RewardView["id"], items: readonly MenuItem[]): string {
  if (id === "bagPaz") return PRODUCT_IMAGES.PAZ!;
  // the welcome: the COMPETITION 90+ in an Origami, the house's studio photograph
  if (id === "welcome") return "/menu/co/co-p-filtrado-competition-v2.webp";
  const cup = items.find((item) => item.id === "co-cappuccino");
  const visual = cup ? visualFor(cup) : null;
  return visual ? (visual.kind === "photo" ? visual.photo.src : visual.src) : PRODUCT_IMAGES.PAZ!;
}

/**
 * The rewards, as a game: the cerezas in big, a road with one stop per reward that the balance
 * fills, and each reward as a card with its picture and where it stands (ready, or how much is
 * missing, with a bar). A reward waiting at the counter, the one-time cédula and the prepaid
 * balance keep their places; how it works closes the page in three steps.
 */
export function RewardsScreen() {
  const copy = useCopy();
  const { date, money, market } = useLocale();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const { account, redeem, cancelRedemption } = useAccount();
  const walletOn = useFlag("wallet");
  const [working, setWorking] = useState<string | null>(null);
  const [counterOpen, setCounterOpen] = useCounterOpen();
  if (!account) return null;
  const play = copy.homeSections.rewardsPlay;

  const balance = account.points;
  // the welcome (free, once) is a gift, not a stop on the road of cerezas: it goes first
  const welcome = account.rewards.find((reward) => reward.cost === 0) ?? null;
  const byCost = account.rewards.filter((reward) => reward.cost > 0).sort((a, b) => a.cost - b.cost);
  const next = byCost.find((reward) => reward.cost > balance);
  const reachable = byCost.filter((reward) => reward.cost <= balance);
  const best = reachable[reachable.length - 1];
  const fill = roadFill(balance, byCost.map((reward) => reward.cost));
  const needsId = account.nudges.includes("show_cedula_at_counter");
  // the ready ones first (the dearest on top), then the rest from the closest
  const cards = [...(welcome ? [welcome] : []), ...[...reachable].reverse(), ...byCost.filter((reward) => reward.cost > balance)];
  const held = account.activeRedemption;
  const frozenAt = account.redemptionsFrozenUntil;
  const frozenUntil = frozenAt && Date.parse(frozenAt) > Date.now() ? `${date(frozenAt)}, ${clockTime(frozenAt, market.locale)}` : null;
  const funds = account.balance ?? 0;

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
    <HomePage testId="rewards-page" title={copy.homeSections.rewardsTitle} below={<CounterSheets open={counterOpen} onClose={() => setCounterOpen(false)} />}>
      <div data-testid="rewards">
        {/* a reward waiting at the counter: it stays in sight until it is handed over */}
        <AnimatePresence initial={false}>
          {held ? (
            <motion.div key={held.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginBottom: 16 }}>
              <HeldReward redemption={held} until={clockTime(held.expiresAt, market.locale)} busy={working === "cancel"} onShow={() => setCounterOpen(true)} onCancel={() => void onCancel()} />
            </motion.div>
          ) : null}
        </AnimatePresence>

        {/* the cerezas and the road of rewards */}
        <div className="rw-hero" data-testid="rewards-hero">
          <div className="kicker rw-hero-kicker">{play.balanceKicker}</div>
          <div className="rw-balance">
            <span className="serif rw-balance-number" data-testid="rewards-balance">{balance.toLocaleString("es-CO")}</span>
            <span className="rw-balance-unit">{play.unit}</span>
          </div>
          <div className="rw-next" data-testid="next-reward">
            {best ? play.readyNow(copy.rewards[best.id].name) : next ? play.toNext(copy.rewards[next.id].name, next.cost - balance) : play.allReady}
          </div>
          {best && next ? <div className="rw-next-sub">{play.toNext(copy.rewards[next.id].name, next.cost - balance)}</div> : null}
          {best && !next ? <div className="rw-next-sub">{play.allReady}</div> : null}

          <div className="rw-road" role="img" aria-label={play.road} data-testid="rewards-road">
            <div className="rw-track">
              <motion.div className="rw-fill" initial={{ width: 0 }} animate={{ width: `${fill * 100}%` }} transition={{ type: "spring", stiffness: 60, damping: 18, delay: 0.15 }} />
            </div>
            {byCost.map((reward, index) => {
              const reached = balance >= reward.cost;
              const isNext = reward.id === next?.id;
              return (
                <div key={reward.id} className="rw-stop" style={{ left: `${stopAt(index, byCost.length) * 100}%` }} data-reached={reached ? "1" : "0"} data-next={isNext ? "1" : "0"} data-testid={`rewards-stop-${reward.id}`}>
                  <span className="rw-dot">
                    {reached ? (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M5 12.5l4.5 4.5L19 7.5" />
                      </svg>
                    ) : null}
                  </span>
                  <span className="rw-stop-label">
                    <span className="rw-stop-cost">{reward.cost.toLocaleString("es-CO")}</span>
                    <span className="rw-stop-name">{copy.rewards[reward.id].short}</span>
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* one step before the first reward, said once for the whole page */}
        {needsId ? (
          <div className="rw-note" data-testid="redeem-needs-id">
            <span className="rw-note-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="5.5" width="18" height="13" rx="2.4" />
                <circle cx="9" cy="11" r="2.2" />
                <path d="M5.8 16c.6-1.5 1.8-2.2 3.2-2.2s2.6.7 3.2 2.2M14.5 10h4M14.5 13.5h3" />
              </svg>
            </span>
            <span>
              <span className="rw-note-title">{play.idTitle}</span>
              <span className="rw-note-body">{play.idBody}</span>
            </span>
          </div>
        ) : null}
        {/* after a reset at the counter: said once for the whole list */}
        {frozenUntil ? (
          <div style={{ fontSize: 13, color: "var(--roast)", margin: "14px 0 0", lineHeight: 1.4 }} data-testid="redeem-frozen">{copy.redeem.frozenUntil(frozenUntil)}</div>
        ) : null}

        {/* each reward, as a card */}
        <div className="rw-cards">
          {cards.map((reward) => (
            <RewardCard key={reward.id} reward={reward} points={balance} picture={rewardPicture(reward.id, catalog.items)} busy={working === reward.id} frozenUntil={frozenUntil} needsId={needsId} onRedeem={() => void onRedeem(reward)} />
          ))}
        </div>

        {/* how it works, in three steps */}
        <div className="rw-how" data-testid="rewards-how">
          <div className="kicker">{play.howTitle}</div>
          <div className="rw-steps">
            {[play.howBuy, play.howEarn, play.howRedeem].map((step, index) => (
              <div key={step} className="rw-step">
                <span className="rw-step-n">{index + 1}</span>
                <span>{step}</span>
              </div>
            ))}
          </div>
          <div className="rw-fine">{play.fine}</div>
          <div className="rw-fine" data-testid="no-expiry">{copy.home.noExpiry}</div>
        </div>

        {/* «Viajes al origen» (27-Dec): inside Premios, on its way */}
        <Glass flat style={{ padding: 16, marginTop: 18, background: "rgba(122,67,40,0.08)", display: "flex", gap: 14, alignItems: "center" }} data-testid="rewards-trips">
          <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 20, flexShrink: 0, display: "grid", placeItems: "center", background: "#fff", color: "var(--roast)" }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
              <circle cx="12" cy="10" r="2.4" />
            </svg>
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="kicker" style={{ color: "var(--roast)" }}>{play.tripsKicker} · {copy.oneScreen.soonTag}</div>
            <div className="serif" style={{ fontSize: 19, lineHeight: 1.1, marginTop: 2 }}>{play.tripsTitle}</div>
            <div style={{ fontSize: 12.5, color: "var(--smoke)", marginTop: 4, lineHeight: 1.4 }}>{play.tripsBody}</div>
          </div>
        </Glass>

        {/* the prepaid balance, once the house switches it on */}
        {walletOn ? (
          <Press quiet onClick={() => navigate("/home/recargar")} data-testid="open-wallet" style={{ display: "block", width: "100%", textAlign: "left", marginTop: 18 }}>
            <Glass flat style={{ padding: 14, background: "rgba(122,67,40,0.08)", display: "flex", alignItems: "center", gap: 14 }}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--roast)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="6" width="18" height="13" rx="3" />
                <path d="M3 10h18M16 15h2" />
              </svg>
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
 * One reward as a card: its picture, its name and cost, and where it stands. The server says
 * whether it can be asked for and, if not, why; the card says it in a few words: ready (with the
 * button), how much is missing (with a bar), or what is in the way (a rest after a password
 * reset, another reward already waiting). The one-time cédula is said once, above the cards.
 */
function RewardCard({ reward, points, picture, busy, frozenUntil, needsId, onRedeem }: { reward: RewardView; points: number; picture: string; busy: boolean; frozenUntil: string | null; needsId: boolean; onRedeem: () => void }) {
  const copy = useCopy();
  const play = copy.homeSections.rewardsPlay;
  const missing = pointsStillNeeded(points, reward.cost);
  const short = missing > 0;
  const progress = reward.cost > 0 ? Math.min(1, points / reward.cost) : 1;
  const why =
    reward.available || short || reward.blockedBy === null || reward.blockedBy === "insufficient"
      ? null
      : reward.blockedBy === "verification_required"
        ? reward.requiredLevel >= 2
          ? copy.redeem.later
          : needsId
            ? null // the page already says it, once
            : copy.redeem.needsIdShort
        : reward.blockedBy === "redemptions_frozen"
          ? frozenUntil
            ? null // the page already says until when
            : copy.redeem.frozen
          : reward.blockedBy === "hold_active"
            ? copy.redeem.holdActive
            : copy.redeem.off;
  return (
    <div className="rw-card" data-state={short ? "later" : reward.available ? "ready" : "blocked"} data-testid={`reward-${reward.id}`}>
      <span className={reward.id === "invite" ? "rw-pic rw-pic-two" : reward.id === "welcome" ? "rw-pic rw-pic-studio" : "rw-pic"} aria-hidden="true">
        <img src={picture} alt="" loading="lazy" />
        {reward.id === "invite" ? <img className="rw-pic-second" src={picture} alt="" loading="lazy" /> : null}
      </span>
      <div className="grow" style={{ minWidth: 0 }}>
        {!short ? <span className="rw-badge">{reward.available ? play.ready : play.reached}</span> : null}
        <div className="serif rw-name">{copy.rewards[reward.id].name}</div>
        <div className="rw-meta">
          {reward.cost > 0 ? play.cost(reward.cost) : play.free} · {copy.rewards[reward.id].note}
        </div>
        {short ? (
          <div className="rw-progress" data-testid={`reward-${reward.id}-progress`}>
            <div className="rw-progress-track">
              <motion.div className="rw-progress-fill" initial={{ width: 0 }} animate={{ width: `${progress * 100}%` }} transition={{ type: "spring", stiffness: 70, damping: 18, delay: 0.25 }} />
            </div>
            <div className="rw-progress-text">
              <span>{copy.home.missingPoints(missing)}</span>
              <span>{play.percent(Math.floor(progress * 100))}</span>
            </div>
          </div>
        ) : null}
        {why ? <div className="rw-why" data-testid={`reward-${reward.id}-why`}>{why}</div> : null}
        {!short && reward.available ? (
          <Press className="ink-button rw-redeem" onClick={onRedeem} disabled={busy} data-testid={`redeem-${reward.id}`}>
            {busy ? copy.redeem.working : copy.home.redeem}
          </Press>
        ) : null}
      </div>
    </div>
  );
}
