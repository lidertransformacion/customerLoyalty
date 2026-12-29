import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import type { CampaignCard, FeedbackDue } from "@/src/contract/api";
import { storeName } from "@/src/data/program";
import { formatMeters } from "@/src/i18n/strings";

import { cardCode, clockTime, firstNameOf } from "../core/account";
import type { CourtesyKind } from "../core/courtesy";
import { haptics } from "../core/haptics";
import { readVisit } from "../core/market";
import { feedbackDueNow } from "../core/feedback-prompt";
import { DECLINE, showProfileCard } from "../core/profile-details";
import { bannerDue, bannerShown, localDay, notNow as tasteNotNow, otherSheetShown, sheetDue, sheetShown } from "../core/taste-prompt";
import { BRAND, PHOTOS, photoSpec } from "../core/photos";
import { SEALS_PER_COLLECTION, sealCollection } from "../core/seals";
import { useCopy, useLocale } from "../i18n";
import { LivingPhoto } from "../motion/living-photo";
import { useAccount } from "../state/account";
import { useConfig, useFlag } from "../state/config";
import { useFeedback } from "../state/feedback";
import { usePresence } from "../state/presence";
import { useTastePrompt } from "../state/taste-prompt";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { Sheet } from "../ui/sheet";
import { ContactSheet } from "./contact-sheet";
import { CounterSheet } from "./counter-sheet";
import { FeedbackSheet } from "./feedback-sheet";
import { MemberCard } from "./home-card";
import { HeldReward, RoastFlash } from "./home-pages";
import { geoById } from "../core/stores";
import { whereIs } from "../core/where";
import { OpenOrderCard } from "./order-status";
import { HomeBooking } from "./bookings";
import { ProfileDetailsSheet } from "./profile-details";
import { RedeemedSheet } from "./redeemed-sheet";
import { StorePicker } from "./store-picker";
import { TasteBanner, TasteSheet } from "./taste-home";
import { AskRow, isNewMember, markWelcomeSeen, welcomeSeen, WelcomeSheet } from "./welcome-sheet";
import "./taste.css";
import "./home.css";

type Copy = ReturnType<typeof useCopy>;

function moment(): "morning" | "afternoon" | "evening" {
  const hour = new Date().getHours();
  if (hour < 12) return "morning";
  if (hour < 18) return "afternoon";
  return "evening";
}

function greeting(copy: Copy): string {
  const m = moment();
  return m === "morning" ? copy.greeting.morning : m === "afternoon" ? copy.greeting.afternoon : copy.greeting.evening;
}


/**
 * The benefits of the one screen (27-Dec, Santiago's order): Premios, Reservas, Pedidos and «Crea
 * con nosotros» open their pages; Retos and «Aprende con nosotros» are on their way and say so in a
 * sheet. «Viajes» lives inside Premios; «Historial» is the card's third action.
 */
export type BenefitKey = "rewards" | "bookings" | "orders" | "challenges" | "create" | "learn";
export type SoonKey = "bookings" | "challenges" | "trips" | "create" | "learn" | "barista";
const BENEFITS: { key: BenefitKey; to?: string }[] = [
  { key: "rewards", to: "/home/premios" },
  { key: "bookings", to: "/reservas" },
  { key: "orders", to: "/pedidos" },
  { key: "challenges" },
  { key: "create", to: "/crea" },
  { key: "learn" },
];

/**
 * Messages of the house already reported as shown, and the ones the member closed or followed,
 * for as long as this page lives (one opening of the app). The server keeps the real count: a
 * Home card stops once its cap is reached or it was closed; a pop-up comes back on the next opening.
 */
const campaignsShown = new Set<string>();
/** A pop-up campaign waits this long after Home opens, so the app is seen first. */
const POPUP_DELAY_MS = 2000;
const campaignsClosed = new Set<string>();

/** An in-app route and nothing else: a message of the house never opens an outside link. */
function inAppRoute(route: string | null): string | null {
  return route && /^\/(?!\/)[A-Za-z0-9/_-]*$/.test(route) ? route : null;
}

function campaignPhoto(key: string | null) {
  if (key && PHOTOS[key]) return photoSpec(key);
  if (key && PHOTOS[`${key}.jpg`]) return photoSpec(`${key}.jpg`);
  return photoSpec("coffee.jpg");
}

/**
 * The house on one screen (15-Dec, Felipe's order). The member's initial (to the settings) and the
 * house's wordmark on top, the greeting and the store, the one card (Café: a clean front with ten
 * seals; the balance and the code on its back; QR, balance and the logbook under it), the benefits
 * as a grid, what needs attention now (an order at the bar, a reward waiting, a word from the
 * house), the table when a QR was scanned, the barista of the day, and the origin of the coffee.
 * No tabs: the menu is not part of the app any more, it lives on the table's QR.
 */
export function Home() {
  const copy = useCopy();
  const { market, date } = useLocale();
  const navigate = useNavigate();
  const { account, status, dispatch, flash, celebration, cancelRedemption, track, trackCampaign, justJoined, clearJoined, receipt, closeReceipt, setProfileDetails } = useAccount();
  const presence = usePresence();
  const profileOn = useFlag("profile_details");
  const tasteOn = useFlag("taste_questions");
  // «¿Cómo estuvo?» after a delivered order or a registered purchase (schema 6)
  const feedbackOn = useFlag("feedback");
  const feedback = useFeedback(account?.id ?? null, feedbackOn && status === "member");
  const [feedbackOpen, setFeedbackOpen] = useState<FeedbackDue | null>(null);
  // beans earn double only while the counter counts them so; off, Home promises the plain number
  const grainDouble = useFlag("grain_at_counter");
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileDismissed, setProfileDismissed] = useState(false);
  // the card turned to its back (the balance and the code), and the benefit on its way being explained
  const [flipped, setFlipped] = useState(false);
  const [soon, setSoon] = useState<SoonKey | null>(null);
  // «Mesa» only when the table's QR was scanned (`/?sede=…&mesa=…`)
  const visit = readVisit();
  const [tasteSheetOpen, setTasteSheetOpen] = useState(false);
  const taste = useTastePrompt(account?.id ?? null);
  // the house Home names: the one the phone is in, the nearest, or the member's own (core/where.ts)
  const where = useMemo(() => whereIs(presence.simulated ? geoById(presence.simulated) : presence.position), [presence.position, presence.simulated]);
  const [storesOpen, setStoresOpen] = useState(false);
  // 29-Dec: the page leaves room under its last buttons while the order button floats over them
  const [hasOpenOrder, setHasOpenOrder] = useState(false);
  const [counterOpen, setCounterOpen] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [, setClosedCount] = useState(0);
  const [greeted, setGreeted] = useState(false);



  // A new member sees the house and the welcome first; the offer to leave a contact comes a moment later.
  useEffect(() => {
    if (!justJoined) {
      setGreeted(false);
      return;
    }
    const timer = window.setTimeout(() => setGreeted(true), 2200);
    return () => window.clearTimeout(timer);
  }, [justJoined]);

  // The counter registered something, or handed the reward over: the code has done its work,
  // and a registered purchase may now be rated.
  useEffect(() => {
    if (celebration > 0) setCounterOpen(false);
    if (celebration > 0) void feedback.refresh();
  }, [celebration, feedback.refresh]);

  const offered = account?.campaign && !campaignsClosed.has(account.campaign.id) ? account.campaign : null;
  // A new member hears the welcome first (their premium experience, why letting us know them
  // pays), then the offer to leave a contact. Once per member on this phone.
  const identityOn = useFlag("identity_verification");
  const orderOn = useFlag("table_order");
  const [welcomeDone, setWelcomeDone] = useState(() => (account ? welcomeSeen(account.id) : true));
  // only while the house still holds the welcome experience for them (it leaves the list once handed over)
  // the dot on «Premios»: rewards the server says can be asked for right now
  const readyRewards = account?.rewards.filter((reward) => reward.available).length ?? 0;
  const welcomeHeld = !!account?.rewards.some((reward) => reward.id === "welcome");
  const welcomeDue = !!account && welcomeHeld && !welcomeDone && (justJoined || isNewMember(account.createdAt, new Date()));
  const [welcomeReady, setWelcomeReady] = useState(false);
  useEffect(() => {
    if (!welcomeDue) return;
    const timer = window.setTimeout(() => setWelcomeReady(true), 900);
    return () => window.clearTimeout(timer);
  }, [welcomeDue]);
  // the opening question about location goes first; the rest wait for it
  const welcomeOpen = welcomeDue && welcomeReady && !presence.promptDue;
  const closeWelcome = (then?: string) => {
    if (account) markWelcomeSeen(account.id);
    setWelcomeDone(true);
    if (then) navigate(then);
  };
  // the email is offered only while the house opens that door (29-Dec: closed until Libertario has its own domain)
  const { otp } = useConfig();
  const contactDue = justJoined && otp.emailDoor && !!account?.nudges.includes("add_contact");
  const contactOpen = contactDue && greeted && !welcomeDue && !presence.promptDue;
  const courtesyLive = presence.live && !!presence.courtesy;
  const campaignCard = offered && offered.surface === "home_card" && !courtesyLive ? offered : null;
  const popupDue = offered && offered.surface === "sheet" && !contactDue && !welcomeDue && !presence.promptDue && !counterOpen && !receipt ? offered : null;
  // the pop-up opens two seconds after the app does, once per opening (it comes back on the next one)
  const [popReady, setPopReady] = useState<string | null>(null);
  useEffect(() => {
    if (!popupDue || popReady === popupDue.id) return;
    const timer = window.setTimeout(() => setPopReady(popupDue.id), POPUP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [popupDue, popReady]);
  const campaignSheet = popupDue && popReady === popupDue.id ? popupDue : null;
  const onScreen = campaignCard ?? campaignSheet;
  // the optional details wait their turn: the slot holds one card, and a new member first sees the house and the contact offer
  // «Déjanos conocerte»: the banner takes the slot when its turn comes (core/taste-prompt.ts), never on the first visit
  const today = localDay(new Date());
  // the optional asks (taste, profile) sit at the head of «Para ti»
  const atFirst = true;
  const tasteInput = taste.memory ? { flagOn: tasteOn, answered: (account?.tasteAnswers.length ?? 0) > 0, memory: taste.memory, today } : null;
  const tasteBanner = !!tasteInput && atFirst && !courtesyLive && !campaignCard && !contactDue && bannerDue(tasteInput);
  const otherSheet = !!receipt || contactOpen || profileOpen || !!campaignSheet || counterOpen || storesOpen || !!feedbackOpen || soon !== null;
  // «¿Cómo estuvo?»: once per visit, never beside another sheet (core/feedback-prompt.ts)
  const feedbackNow =
    !!feedback.memory &&
    !feedbackOpen &&
    feedbackDueNow({
      flagOn: feedbackOn,
      due: feedback.due,
      memory: feedback.memory,
      otherSheet: !!receipt || contactOpen || profileOpen || !!campaignSheet || counterOpen || storesOpen || tasteSheetOpen || soon !== null || !!flash,
      justJoined,
      now: Date.now(),
    });
  const tasteSheetDue = !!tasteInput && !tasteBanner && !otherSheet && !justJoined && !welcomeDue && !presence.promptDue && !courtesyLive && sheetDue(tasteInput);
  const profileCard = atFirst && showProfileCard({
    flagOn: profileOn,
    nudged: !!account?.nudges.includes("profile_details"),
    slotTaken: courtesyLive || !!campaignCard || contactDue || tasteBanner,
    dismissed: profileDismissed,
  });

  // the banner on screen today: it rests three days from today
  useEffect(() => {
    if (tasteBanner) taste.update((memory) => bannerShown(memory, today));
  }, [tasteBanner, today, taste.update]);

  // another sheet opened on Home today: the taste sheet waits for another day
  useEffect(() => {
    if (otherSheet) taste.update((memory) => otherSheetShown(memory, today));
  }, [otherSheet, today, taste.update]);

  // the pop-up, a moment after Home settles, at most once a week
  useEffect(() => {
    if (!tasteSheetDue || tasteSheetOpen) return;
    const timer = window.setTimeout(() => {
      setTasteSheetOpen(true);
      taste.update((memory) => sheetShown(memory, today));
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [tasteSheetDue, tasteSheetOpen, today, taste.update]);

  // the rating sheet, a moment after Home settles
  useEffect(() => {
    if (!feedbackNow || !feedback.due) return;
    const due = feedback.due;
    const timer = window.setTimeout(() => {
      setFeedbackOpen(due);
      feedback.markShown(due.subjectId);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [feedbackNow, feedback.due, feedback.markShown]);

  // Said once per message while the page lives: the house counts how often a member has seen it.
  useEffect(() => {
    if (!onScreen || campaignsShown.has(onScreen.id)) return;
    campaignsShown.add(onScreen.id);
    trackCampaign("campaign_shown", onScreen.id);
  }, [onScreen, trackCampaign]);

  if (!account) return null;

  const closeCampaign = (campaign: CampaignCard, how: "dismissed" | "tapped") => {
    campaignsClosed.add(campaign.id);
    setClosedCount((n) => n + 1);
    trackCampaign(how === "tapped" ? "campaign_tapped" : "campaign_dismissed", campaign.id);
    const route = how === "tapped" ? inAppRoute(campaign.ctaRoute) : null;
    if (route) navigate(route);
  };

  /* ---------- the numbers the screen shows, all from the server ---------- */

  const firstName = firstNameOf(account.name);
  const orderCount = account.order.reduce((sum, line) => sum + line.quantity, 0);
  const held = account.activeRedemption;

  const onNotNow = async () => {
    if (working) return;
    setWorking("profile");
    // hidden at once; it comes back only if the house could not be told
    setProfileDismissed(true);
    const done = await setProfileDetails(DECLINE);
    if (!done) setProfileDismissed(false);
    setWorking(null);
  };

  const onCancel = async () => {
    if (working) return;
    setWorking("cancel");
    await cancelRedemption();
    setWorking(null);
  };

  const seals = sealCollection(account.stamps);

  /** «Mostrar QR»: the card turns over to its code; once it shows, the code opens full screen for the reader. */
  const showQr = () => {
    haptics.select();
    if (flipped) setCounterOpen(true);
    else setFlipped(true);
  };

  /** The optional ask of the moment («Déjanos conocerte», the optional details), at the head of the first section. */
  const nudgeSlot = (
    <AnimatePresence initial={false}>
      {tasteBanner ? (
        <motion.div key="taste-banner" initial={{ opacity: 0, y: -12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginBottom: 32 }}>
          <TasteBanner onStart={() => navigate("/gustos")} onNotNow={() => taste.update((memory) => tasteNotNow(memory, today, "banner"))} />
        </motion.div>
      ) : profileCard ? (
        <motion.div key="profile-card" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginBottom: 32 }}>
          <Glass flat style={{ padding: 16, background: "var(--cream)" }} data-testid="profile-card">
            <div className="kicker">{copy.settings.aboutYou}</div>
            <div className="serif" style={{ fontSize: 22, lineHeight: 1.1, marginTop: 4 }}>{copy.profileDetails.cardTitle}</div>
            <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 6, lineHeight: 1.4 }}>{copy.profileDetails.cardBody}</div>
            <div className="row" style={{ marginTop: 12, gap: 8 }}>
              <Press className="ink-button" style={{ minHeight: 44, flex: 1 }} onClick={() => setProfileOpen(true)} data-testid="profile-card-answer">{copy.profileDetails.answer}</Press>
              <Press quiet onClick={() => void onNotNow()} disabled={working === "profile"} style={{ color: "var(--roast)", padding: "0 10px", fontSize: 14, fontWeight: 500 }} data-testid="profile-card-not-now">
                {copy.profileDetails.notNow}
              </Press>
            </div>
          </Glass>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );

  return (
    <Screen testId="home">
      <div className="scroll" style={{ paddingBottom: hasOpenOrder ? "calc(var(--sab) + 96px)" : "calc(var(--sab) + 24px)" }}>
        {/* header: the member's initial (to the settings) on the left, the house's wordmark on the right */}
        <div className="pad pad-top row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <button onClick={() => navigate("/settings")} aria-label={copy.casa.settings} data-testid="open-settings" style={{ width: 40, height: 40, borderRadius: 20, overflow: "hidden", display: "grid", placeItems: "center", background: "var(--cream)", flexShrink: 0 }}>
            <span className="serif" style={{ fontSize: 17, color: "var(--roast)" }}>{firstName.slice(0, 1)}</span>
          </button>
          <div className="row" style={{ gap: 10 }}>
            <AnimatePresence>
              {orderCount > 0 ? (
                <motion.button
                  key="cart"
                  className="home-cart"
                  initial={{ scale: 0, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0, opacity: 0 }}
                  whileTap={{ scale: 0.92 }}
                  onClick={() => navigate("/table")}
                  aria-label={copy.casa.inOrder(orderCount)}
                  data-testid="home-order-badge"
                >
                  {/* a shopping cart, and the count of products floating on its corner */}
                  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M2.8 3.5h2.4l2.3 11.2a1.6 1.6 0 0 0 1.6 1.3h8.4a1.6 1.6 0 0 0 1.6-1.2l1.6-6.6H6.2" />
                    <circle cx="9.6" cy="19.6" r="1.25" />
                    <circle cx="17.2" cy="19.6" r="1.25" />
                  </svg>
                  <motion.span key={orderCount} className="home-cart-count" initial={{ scale: 0.4 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 520, damping: 18 }} aria-hidden="true" data-testid="home-order-count">
                    {orderCount > 99 ? "99+" : orderCount}
                  </motion.span>
                </motion.button>
              ) : null}
            </AnimatePresence>
            <img src={BRAND.wordmark} alt={copy.brand} style={{ height: 26, width: "auto" }} />
          </div>
        </div>

        <div className="pad" style={{ marginTop: 10 }}>
          <div className="kicker">{greeting(copy)}</div>
          <h1 className="serif" style={{ fontSize: 32, margin: "2px 0 0", lineHeight: 1.05 }} data-testid="home-name">{firstName}</h1>
          {/* where the phone is: the house it is in, the nearest one, or the member's own; a tap opens the houses */}
          <div className="row" style={{ marginTop: 4, gap: 10, flexWrap: "wrap" }}>
            <Press quiet onClick={() => setStoresOpen(true)} className="row" style={{ gap: 8, minHeight: 32 }} data-testid="open-stores" data-where={where.kind}>
              <span className={where.kind === "inside" ? "where-dot here" : where.kind === "soon" || where.kind === "elsewhere" ? "where-dot quiet" : "where-dot"} />
              <span className="serif-italic" style={{ fontSize: 17, color: "var(--roast)" }} data-testid="home-store">
                {where.kind === "inside" || where.kind === "near" || where.kind === "far"
                  ? storeName(where.store.id)
                  : account.storeChosen === false
                    ? copy.presence.chooseHouse
                    : storeName(account.storeId)}
              </span>
              <span style={{ color: "var(--smoke)", fontSize: 13 }} data-testid="home-store-note">
                {where.kind === "inside"
                  ? copy.presence.here
                  : where.kind === "near"
                    ? copy.presence.away(formatMeters(where.meters))
                    : where.kind === "far"
                      ? copy.presence.nearest(formatMeters(where.meters))
                      : where.kind === "soon"
                        ? copy.presence.soon(copy.presence.cities[where.city])
                        : where.kind === "elsewhere"
                          ? copy.presence.elsewhere
                          : account.storeChosen === false
                            ? ""
                            : copy.presence.yourHouse}{" "}
                ›
              </span>
            </Press>
            {presence.permission === "idle" ? (
              <Press quiet className="where-ask" onClick={presence.ask} data-testid="home-use-location">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
                  <circle cx="12" cy="10" r="2.4" />
                </svg>
                {copy.presence.useLocation}
              </Press>
            ) : null}
          </div>
        </div>

        {/* the one card: Café. A tap turns it to the balance and the code for the counter; under it, what is done with it */}
        <div className="pad home-top" style={{ marginTop: 16 }} data-testid="home-card">
          <MemberCard
            name={account.name}
            code={cardCode(account)}
            points={account.points}
            memberSince={date(account.createdAt)}
            label={copy.tiers.names.cafe}
            tier="cafe"
            stamps={account.stamps}
            flipped={flipped}
            onFlip={setFlipped}
            onOpenQr={() => setCounterOpen(true)}
          />
          <CardActions
            balanceShown={flipped}
            onQr={showQr}
            onBalance={() => {
              haptics.select();
              setFlipped((shown) => !shown);
            }}
            onHistory={() => navigate("/home/historial")}
          />
          {/* «La Brújula»: the seals of the collection in hand, one tap to the logbook */}
          <div className="home-tier-slot">
            <Press quiet type="button" className="home-tier-line" data-tier="cafe" onClick={() => navigate("/home/brujula")} data-testid="home-brujula-line">
              <span className="home-tier-dot" aria-hidden="true" />
              <span className="grow">{copy.oneScreen.brujulaRow(seals.filled, SEALS_PER_COLLECTION)}</span>
              <span className="home-tier-go" aria-hidden="true">›</span>
            </Press>
          </div>
        </div>

        {/* the benefits, as a grid of the card's own buttons: two open their pages, the rest are on their way */}
        <div className="pad" style={{ marginTop: 22 }}>
          <div className="kicker">{copy.oneScreen.benefitsLabel}</div>
          <nav className="quick-actions home-benefits" aria-label={copy.oneScreen.benefitsLabel} data-testid="home-benefits">
            {BENEFITS.map((benefit) => (
              <Press
                key={benefit.key}
                className={benefit.to ? "quick-action" : "quick-action soon"}
                onClick={() => (benefit.to ? navigate(benefit.to) : setSoon(benefit.key as SoonKey))}
                data-testid={`home-benefit-${benefit.key}`}
                data-soon={benefit.to ? undefined : "1"}
              >
                <span className="quick-action-icon" aria-hidden="true">
                  <BenefitIcon kind={benefit.key} />
                </span>
                <span className="quick-action-label">{copy.oneScreen.benefits[benefit.key]}</span>
                {benefit.key === "rewards" && readyRewards > 0 ? (
                  <motion.span key={readyRewards} className="quick-action-badge" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 520, damping: 22 }} aria-label={copy.homeSections.readyBadge(readyRewards)} data-testid="home-rewards-badge">
                    {readyRewards}
                  </motion.span>
                ) : null}
                {!benefit.to ? <span className="quick-action-soon" aria-hidden="true">{copy.oneScreen.soonTag}</span> : null}
              </Press>
            ))}
          </nav>
        </div>

        {/* an order sent from the menu, while the bar still has it (schema 4) */}
        {/* a table reserved from the app, while the house holds it (schema 17) */}
        <HomeBooking />

        {/* a reward waiting at the counter: it stays in sight until it is handed over */}
        <AnimatePresence initial={false}>
          {held ? (
            <motion.div key={held.id} className="pad" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginTop: 14 }}>
              <HeldReward redemption={held} until={clockTime(held.expiresAt, market.locale)} busy={working === "cancel"} onShow={() => setCounterOpen(true)} onCancel={() => void onCancel()} />
            </motion.div>
          ) : null}
        </AnimatePresence>

        {/* a word from the house: something on it with a reason, or a message written in the panel. Never a clock. */}
        <AnimatePresence>
          {courtesyLive && presence.courtesy ? (
            <motion.div key={presence.courtesy.id} className="pad" initial={{ opacity: 0, y: -16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginTop: 14 }}>
              <LivingPhoto photo={{ ...visualForCourtesy(presence.courtesy.kind) }} radius={26} style={{ minHeight: 210 }} testId="courtesy-card">
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0.15), rgba(27,22,18,0.82) 70%)" }} />
                <div style={{ position: "absolute", inset: 0, padding: 18, display: "flex", flexDirection: "column", justifyContent: "flex-end", color: "#fff" }}>
                  <span className="kicker" style={{ color: "rgba(255,255,255,0.75)" }}>{copy.courtesy.kicker} · {storeName(presence.courtesy.storeId)}</span>
                  <div className="serif" style={{ fontSize: 28, lineHeight: 1.05, marginTop: 6 }} data-testid="courtesy-title">{copy.courtesy.catalog[presence.courtesy.kind].title(storeName(presence.courtesy.storeId))}</div>
                  <div style={{ fontSize: 14, color: "rgba(255,255,255,0.85)", marginTop: 4 }}>{copy.courtesy.catalog[presence.courtesy.kind].detail}</div>
                  <div className="row" style={{ marginTop: 14, gap: 8 }}>
                    <Press className="ink-button" style={{ background: "#fff", color: "var(--ink)", minHeight: 44, flex: 1 }} onClick={presence.claim} data-testid="courtesy-claim">{copy.courtesy.activate}</Press>
                    <Press quiet onClick={presence.dismiss} style={{ color: "rgba(255,255,255,0.8)", padding: "0 10px", fontSize: 14 }} data-testid="courtesy-dismiss">{copy.web.close}</Press>
                  </div>
                </div>
              </LivingPhoto>
            </motion.div>
          ) : campaignCard ? (
            <motion.div key={campaignCard.id} className="pad" initial={{ opacity: 0, y: -16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginTop: 14 }}>
              <LivingPhoto photo={campaignPhoto(campaignCard.imageKey)} radius={26} style={{ minHeight: 210 }} testId="campaign-card">
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0.15), rgba(27,22,18,0.82) 70%)" }} />
                <div style={{ position: "absolute", inset: 0, padding: 18, display: "flex", flexDirection: "column", justifyContent: "flex-end", color: "#fff" }}>
                  <span className="kicker" style={{ color: "rgba(255,255,255,0.75)" }}>{campaignCard.content.kicker || copy.campaign.kicker}</span>
                  <div className="serif" style={{ fontSize: 28, lineHeight: 1.05, marginTop: 6 }} data-testid="campaign-title">{campaignCard.content.title}</div>
                  <div style={{ fontSize: 14, color: "rgba(255,255,255,0.85)", marginTop: 4, lineHeight: 1.4 }}>{campaignCard.content.body}</div>
                  <div className="row" style={{ marginTop: 14, gap: 8 }}>
                    <Press className="ink-button" style={{ background: "#fff", color: "var(--ink)", minHeight: 44, flex: 1 }} onClick={() => closeCampaign(campaignCard, "tapped")} data-testid="campaign-cta">
                      {campaignCard.content.ctaLabel || copy.campaign.ok}
                    </Press>
                    <Press quiet onClick={() => closeCampaign(campaignCard, "dismissed")} style={{ color: "rgba(255,255,255,0.8)", padding: "0 10px", fontSize: 14 }} data-testid="campaign-dismiss">{copy.web.close}</Press>
                  </div>
                </div>
              </LivingPhoto>
            </motion.div>
          ) : null}
        </AnimatePresence>

        {/* the rest of the one screen: the table when its QR was scanned, one quiet ask, the barista */}
        <div className="pad home-section" data-testid="home-for-you">
          {/* «Mesa»: only on a visit that began at a table's QR */}
          {visit.table ? (
            <AskRow icon="cup" title={copy.oneScreen.tableTitle(visit.table)} body={copy.oneScreen.tableBody} onClick={() => navigate("/table")} testId="home-ask-table" />
          ) : null}
          {/* one quiet ask at a time: their tastes (data is what unlocks more) */}
          {tasteOn && (account?.tasteAnswers.length ?? 0) === 0 && !tasteBanner ? (
            <AskRow icon="sparkle" title={copy.nudges.tasteTitle} body={copy.nudges.tasteBody} onClick={() => navigate("/gustos")} testId="home-ask-taste" />
          ) : null}
          {/* «Tu barista de hoy»: thanks and a tip for the person who served, on its way (phase 2) */}
          <AskRow icon="person" title={copy.oneScreen.baristaTitle} body={copy.oneScreen.baristaBody} onClick={() => setSoon("barista")} testId="home-ask-barista" />
          {nudgeSlot}
        </div>
      </div>

      {/* an order at the bar: a floating button over the page, to its timeline */}
      <OpenOrderCard onClosed={() => void feedback.refresh()} onOpenChange={setHasOpenOrder} />

      <RoastFlash />

      <StorePicker open={storesOpen} onClose={() => setStoresOpen(false)} />

      <CounterSheet open={counterOpen} onClose={() => setCounterOpen(false)} />

      {/* a reward spent at the till from the code, or undone by a lead: over the code, which renews itself underneath */}
      <RedeemedSheet receipt={receipt} balance={account.points} onClose={closeReceipt} />

      <ProfileDetailsSheet open={profileOpen} onClose={() => setProfileOpen(false)} />

      {/* a benefit on its way: what it will be, in one sentence */}
      <Sheet open={soon !== null} onClose={() => setSoon(null)} kicker={copy.oneScreen.soonKicker} title={soon ? copy.oneScreen.soonTitles[soon] : ""}>
        <div style={{ fontSize: 15, color: "var(--smoke)", lineHeight: 1.45 }} data-testid="soon-body">{soon ? copy.oneScreen.soonBody[soon] : ""}</div>
        <Press className="ink-button" style={{ marginTop: 16 }} onClick={() => setSoon(null)} data-testid="soon-ok">{copy.oneScreen.soonOk}</Press>
      </Sheet>

      {/* «¿Cómo estuvo?»: once per visit, after a delivered order or a registered purchase */}
      <FeedbackSheet due={feedbackOpen} onSend={feedback.send} onClose={() => setFeedbackOpen(null)} />

      {/* «Déjanos conocerte», as a pop-up: at most once a week, never in the first session, never beside another sheet */}
      <TasteSheet
        open={tasteSheetOpen && !otherSheet}
        onStart={() => { setTasteSheetOpen(false); navigate("/gustos"); }}
        onNotNow={() => { setTasteSheetOpen(false); taste.update((memory) => tasteNotNow(memory, today, "sheet")); }}
        onClose={() => setTasteSheetOpen(false)}
      />

      {/* once, to a new member: the premium experience that comes with the account */}
      <WelcomeSheet
        open={welcomeOpen}
        firstName={account ? firstNameOf(account.name) : ""}
        tasteOn={tasteOn}
        tasteAnswered={(account?.tasteAnswers.length ?? 0) > 0}
        identityOn={identityOn}
        verified={(account?.verificationLevel ?? 0) >= 2}
        onClaim={() => closeWelcome("/home/premios")}
        onTaste={() => closeWelcome("/gustos")}
        onIdentity={() => closeWelcome("/home/verificar")}
        onClose={() => closeWelcome()}
      />

      {/* once, right after the account is created: a way to get it back */}
      <ContactSheet open={contactOpen} onClose={clearJoined} />

      {/* a message of the house that opens once on arrival: a pop-up with its picture */}
      <AnimatePresence>
        {campaignSheet ? (
          <motion.div
            key={campaignSheet.id}
            className="campaign-pop-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => closeCampaign(campaignSheet, "dismissed")}
            data-testid="campaign-sheet"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="campaign-pop-title"
              className="campaign-pop"
              initial={{ opacity: 0, scale: 0.92, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 12 }}
              transition={{ type: "spring", stiffness: 300, damping: 26 }}
              onClick={(event) => event.stopPropagation()}
            >
              <Glass className="campaign-pop-card">
                <LivingPhoto photo={campaignPhoto(campaignSheet.imageKey)} radius={0} style={{ height: 230 }} interactive={false} testId="campaign-pop-photo">
                  <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0) 55%, rgba(27,22,18,0.35))" }} />
                </LivingPhoto>
                <Press quiet className="campaign-pop-close" aria-label={copy.web.close} onClick={() => closeCampaign(campaignSheet, "dismissed")} data-testid="campaign-pop-close">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                </Press>
                <div className="campaign-pop-body">
                  <div className="kicker" style={{ color: "var(--roast)" }}>{campaignSheet.content.kicker || copy.campaign.kicker}</div>
                  <div id="campaign-pop-title" className="serif campaign-pop-title" data-testid="campaign-title">{campaignSheet.content.title}</div>
                  <div className="campaign-pop-text">{campaignSheet.content.body}</div>
                  <div className="campaign-pop-actions">
                    <Press className="ink-button" onClick={() => closeCampaign(campaignSheet, "tapped")} data-testid="campaign-cta">
                      {campaignSheet.content.ctaLabel || copy.campaign.ok}
                    </Press>
                    <Press className="ghost-button" onClick={() => closeCampaign(campaignSheet, "dismissed")} data-testid="campaign-dismiss">
                      {copy.campaign.later}
                    </Press>
                  </div>
                </div>
              </Glass>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </Screen>
  );
}

function visualForCourtesy(kind: CourtesyKind) {
  return kind === "firstVisit" ? photoSpec("espresso.jpg") : photoSpec("filter.jpg");
}

type CardActionsProps = {
  balanceShown: boolean;
  onQr: () => void;
  onBalance: () => void;
  /** «Historial»: the statement of cerezas (`/home/historial`). */
  onHistory: () => void;
};

/**
 * Three things a member does with the card, as small quiet pills right under it (27-Dec): the
 * code, the balance, the statement. Small on purpose, so they are not mistaken for the benefits.
 */
function CardActions({ balanceShown, onQr, onBalance, onHistory }: CardActionsProps) {
  const copy = useCopy();
  const icon = { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <div className="card-mini-actions" role="group" aria-label={copy.homeSections.actions} data-testid="quick-actions">
      <Press className="mini-action" onClick={onQr} data-testid="action-qr">
        <svg {...icon} aria-hidden="true">
          <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.4" />
          <rect x="14" y="3.5" width="6.5" height="6.5" rx="1.4" />
          <rect x="3.5" y="14" width="6.5" height="6.5" rx="1.4" />
          <path d="M14 14h2.6v2.6H14zM18.6 14h1.9M14 19.2v1.3M17.3 18.6h3.2v1.9" />
        </svg>
        {copy.homeSections.showQr}
      </Press>
      <Press className={balanceShown ? "mini-action on" : "mini-action"} onClick={onBalance} aria-pressed={balanceShown} data-testid="action-balance">
        {balanceShown ? (
          <svg {...icon} aria-hidden="true">
            <path d="M3 3l18 18" />
            <path d="M10.6 5.2A9.9 9.9 0 0 1 12 5c5.4 0 9 5.2 9.6 7-.3.8-1.1 2.3-2.5 3.7M6.6 6.7C4.4 8.1 2.9 10.2 2.4 12c.6 1.8 4.2 7 9.6 7 1.8 0 3.4-.6 4.7-1.4" />
            <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
          </svg>
        ) : (
          <svg {...icon} aria-hidden="true">
            <path d="M2.4 12C3 10.2 6.6 5 12 5s9 5.2 9.6 7c-.6 1.8-4.2 7-9.6 7s-9-5.2-9.6-7Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
        {balanceShown ? copy.homeSections.hideBalance : copy.homeSections.showBalance}
      </Press>
      <Press className="mini-action" onClick={onHistory} data-testid="action-history">
        <svg {...icon} aria-hidden="true">
          <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
          <path d="M3.5 4.5v4h4M12 7.5V12l3 2" />
        </svg>
        {copy.homeSections.history}
      </Press>
    </div>
  );
}

/** The little icon of each benefit, in the same stroke as the card's actions. */
function BenefitIcon({ kind }: { kind: BenefitKey }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (kind) {
    case "rewards":
      return (
        <svg {...common}>
          <path d="M3.5 9.5h17v4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-4Z" />
          <path d="M5 15.5V20h14v-4.5M12 9.5V20M8.5 9.5c-1.8 0-3-1-3-2.4 0-1.2.9-2.1 2.1-2.1 1.9 0 3.4 2.3 4.4 4.5 1-2.2 2.5-4.5 4.4-4.5 1.2 0 2.1.9 2.1 2.1 0 1.4-1.2 2.4-3 2.4" />
        </svg>
      );
    case "bookings":
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.6" />
          <path d="M3.5 10h17M8 3v4M16 3v4M8 14.5h3" />
        </svg>
      );
    case "challenges":
      return (
        <svg {...common}>
          <path d="M5 4.5v15M5 5h11.5l-2.2 3.5 2.2 3.5H5" />
        </svg>
      );
    case "orders":
      return (
        <svg {...common}>
          <path d="M5 8h12v5.5A5.5 5.5 0 0 1 11.5 19h-1A5.5 5.5 0 0 1 5 13.5Z" />
          <path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17" />
          <path d="M9 3.5c0 1.2-1 1.2-1 2.4M12.5 3.5c0 1.2-1 1.2-1 2.4" />
        </svg>
      );
    case "create":
      return (
        <svg {...common}>
          <path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M6 18l2.1-2.1M15.9 8.1 18 6" />
          <circle cx="12" cy="12" r="3.2" />
        </svg>
      );
    case "learn":
      return (
        <svg {...common}>
          <path d="M3.5 9 12 5l8.5 4-8.5 4-8.5-4ZM7 10.8V15c1.6 1.4 3.3 2 5 2s3.4-.6 5-2v-4.2" />
        </svg>
      );
  }
}
