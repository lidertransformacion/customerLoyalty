import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import type { CampaignCard, FeedbackDue, HomePick } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";
import { storeName } from "@/src/data/program";
import { formatMeters } from "@/src/i18n/strings";

import { clockTime, firstNameOf } from "../core/account";
import type { CourtesyKind } from "../core/courtesy";
import { daypartOf, picksFor, resolveItems, type Daypart } from "../core/daypart";
import { estimatedCerezas } from "../core/earn";
import { feedbackDueNow } from "../core/feedback-prompt";
import { DECLINE, showProfileCard } from "../core/profile-details";
import { bannerDue, bannerShown, localDay, notNow as tasteNotNow, otherSheetShown, sheetDue, sheetShown } from "../core/taste-prompt";
import { resolvePicks } from "../core/taste-visuals";
import { BRAND, PHOTOS, photoSpec, PRODUCT_IMAGES } from "../core/photos";
import { visualFor } from "../core/visuals";
import { useCopy, useLocale } from "../i18n";
import { LivingPhoto } from "../motion/living-photo";
import { Product } from "../motion/product";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { useFlag } from "../state/config";
import { useFeedback } from "../state/feedback";
import { usePresence } from "../state/presence";
import { useTastePrompt } from "../state/taste-prompt";
import { Carousel } from "../ui/carousel";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { ContactSheet } from "./contact-sheet";
import { CounterSheet } from "./counter-sheet";
import { FeedbackSheet } from "./feedback-sheet";
import { HeldReward, RoastFlash, useUsuals } from "./home-pages";
import { geoById } from "../core/stores";
import { whereIs } from "../core/where";
import { OpenOrderCard } from "./order-status";
import { ProfileDetailsSheet } from "./profile-details";
import { RedeemedSheet } from "./redeemed-sheet";
import { StorePicker } from "./store-picker";
import { TasteBanner, TasteSheet, WhySheet } from "./taste-home";
import { AskRow, isNewMember, markWelcomeSeen, welcomeSeen, WelcomeSheet } from "./welcome-sheet";
import { reasonText } from "./taste-parts";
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

const ROASTS = ["co-paz-340-g", "co-libre-340-g", "co-rock-340-g", "co-punk", "co-impacto"];

/** The three pages Home opens, each with its little icon: «Mi Brújula», «Premios», «Historial». */
const SHORTCUTS = [
  { to: "/home/brujula", key: "card", testId: "home-go-brujula" },
  { to: "/home/premios", key: "rewards", testId: "home-go-rewards" },
  { to: "/home/historial", key: "history", testId: "home-go-history" },
] as const;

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
 * The house, by sections. The member's initial (to the settings) and the house's wordmark on top,
 * the greeting and the store, what needs attention now (an order at the bar, a reward waiting, a
 * word from the house), and then one section at a time: «Para ti» first (the moment of the day,
 * the member's own picks, the house coffees), «Mi tarjeta» (the card bank-style: a clean front with
 * ten seals; the balance and the code on its back; QR, balance and levels under it), the rewards
 * and the history.
 */
export function Home() {
  const copy = useCopy();
  const { money, market, lang } = useLocale();
  const navigate = useNavigate();
  const { account, status, dispatch, flash, celebration, cancelRedemption, track, trackCampaign, justJoined, clearJoined, receipt, closeReceipt, setProfileDetails } = useAccount();
  const catalog = useCatalog();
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
  const [whyOpen, setWhyOpen] = useState(false);
  const [tasteSheetOpen, setTasteSheetOpen] = useState(false);
  const taste = useTastePrompt(account?.id ?? null);
  // «¿Lo de siempre?»: the line shows once the member has ordered or looked at something
  const { usuals } = useUsuals(account?.id ?? null);
  // the house Home names: the one the phone is in, the nearest, or the member's own (core/where.ts)
  const where = useMemo(() => whereIs(presence.simulated ? geoById(presence.simulated) : presence.position), [presence.position, presence.simulated]);
  const [storesOpen, setStoresOpen] = useState(false);
  const [counterOpen, setCounterOpen] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [, setClosedCount] = useState(0);
  const [greeted, setGreeted] = useState(false);

  // the moment of the day, from the phone's clock: the house picks for it on its own, no chooser
  const now = new Date();
  const part: Daypart = daypartOf(now.getHours());
  const day = now.getDay();
  const picks = useMemo(() => resolveItems(picksFor(part, day), catalog.items), [catalog, part, day]);
  // «Para ti»: the member's own picks, when their answers and the permission allow it (schema 5)
  const forYou = useMemo(() => (account?.personalised ? resolvePicks(account.picks, catalog.items) : []), [account?.personalised, account?.picks, catalog]);
  // schema 6: picks ranked by the AI profile carry their own Spanish reason
  const byAi = forYou.some(({ pick }) => pick.source === "ai");
  const pickReason = (pick: HomePick) => (pick.source === "ai" && pick.note && lang === "es" ? pick.note : reasonText(copy, pick.reason));
  const roasts = useMemo(() => resolveItems(ROASTS, catalog.items), [catalog]);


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
  const contactDue = justJoined && !!account?.nudges.includes("add_contact");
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
  const otherSheet = !!receipt || contactOpen || profileOpen || !!campaignSheet || counterOpen || storesOpen || !!feedbackOpen;
  // «¿Cómo estuvo?»: once per visit, never beside another sheet (core/feedback-prompt.ts)
  const feedbackNow =
    !!feedback.memory &&
    !feedbackOpen &&
    feedbackDueNow({
      flagOn: feedbackOn,
      due: feedback.due,
      memory: feedback.memory,
      otherSheet: !!receipt || contactOpen || profileOpen || !!campaignSheet || counterOpen || storesOpen || tasteSheetOpen || whyOpen || !!flash,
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

  const pickCard = (item: MenuItem, where: "today" | "for_you", reason?: string) => (
    <PickCard
      key={item.id}
      item={item}
      price={item.price > 0 ? money(item.price) : copy.menu.askAtBar}
      inOrder={account.order.find((line) => line.itemId === item.id)?.quantity ?? 0}
      earns={item.price > 0 ? copy.menu.earns(estimatedCerezas(item, grainDouble)) : ""}
      {...(reason ? { reason, testPrefix: "foryou-" } : {})}
      onOpen={() => {
        track({ type: "pick_tap", itemId: item.id, surface: "/home", section: where });
        navigate(`/item/${item.id}`);
      }}
      onAdd={() => dispatch({ type: "addToTable", itemId: item.id })}
    />
  );

  const toMenu = (
    <Press quiet onClick={() => navigate("/menu")} style={{ color: "var(--roast)", fontWeight: 500, fontSize: 14, minHeight: 34 }} data-testid="start-order">
      {copy.casa.openMenu} →
    </Press>
  );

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

  /** «Para ti»: the moment of the day, the member's own picks, the house coffees. */
  const forYouBody = (
      <div data-testid="for-you-home">
        {/* the moment of the day: to start it, a pause, lunch… */}
        <div data-testid="now">
          <div className="kicker">{copy.homeSections.moments[part]}</div>
          <h2 className="serif" style={{ fontSize: 26, margin: "2px 0 0" }} data-testid="now-title" data-daypart={part}>{copy.homeSections.momentTitles[part]}</h2>
          <Carousel key={part} testId="today-carousel">{picks.map((item) => pickCard(item, "today"))}</Carousel>
        </div>

        {/* the member's own picks, when their answers and the permission allow it */}
        {forYou.length > 0 ? (
          <div data-testid="for-you" style={{ marginTop: 40 }}>
            <div className="kicker" style={{ color: "var(--roast)" }}>{copy.taste.forYouKicker}</div>
            <h2 className="serif" style={{ fontSize: 26, margin: "2px 0 0" }} data-testid="for-you-title" data-source={byAi ? "ai" : "rules"}>{byAi ? copy.taste.forYouTitleAi : copy.taste.forYouTitle}</h2>
            <Press quiet onClick={() => setWhyOpen(true)} className="row" style={{ gap: 6, color: "var(--roast)", fontSize: 13, fontWeight: 500, minHeight: 34, marginTop: 2 }} data-testid="for-you-why">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
              {copy.taste.why}
            </Press>
            <Carousel testId="for-you-carousel">{forYou.map(({ item, pick }) => pickCard(item, "for_you", pickReason(pick)))}</Carousel>
          </div>
        ) : null}

        {/* the house coffees */}
        <div data-testid="coffees" style={{ marginTop: 40 }}>
          <div className="kicker">{copy.casa.roasting}</div>
          <h2 className="serif" style={{ fontSize: 26, margin: "2px 0 0" }}>{copy.homeSections.coffeesTitle}</h2>
          <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 4 }}>{grainDouble ? copy.casa.roastingNote : copy.casa.roastingNotePlain}</div>
          <Carousel testId="roast-carousel">
            {roasts.map((item) => (
              <Press
                key={item.id}
                quiet
                onClick={() => {
                  track({ type: "pick_tap", itemId: item.id, surface: "/home", section: "roasts" });
                  navigate(`/item/${item.id}`);
                }}
                data-testid={`roast-${item.id}`}
                style={{ width: 150, textAlign: "center" }}
              >
                <Product src={PRODUCT_IMAGES[item.profile ?? "PAZ"] ?? PRODUCT_IMAGES.PAZ!} size={130} style={{ margin: "0 auto" }} />
                <div className="serif" style={{ fontSize: 17, marginTop: 2 }}>{item.profile}</div>
                <div style={{ fontSize: 12, color: "var(--smoke)" }}>{item.description.split(".")[0]}</div>
                <div style={{ fontSize: 13, fontWeight: 500, marginTop: 2 }}>{money(item.price)}</div>
              </Press>
            ))}
          </Carousel>
          {toMenu}
        </div>
      </div>
  );

  return (
    <Screen testId="home">
      <div className="scroll with-tabs">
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

        {/* the three pages of the member's Brújula, each with its icon: the card, the rewards, the history */}
        <div className="pad" style={{ marginTop: 16 }}>
          <nav className="quick-actions home-shortcuts" aria-label={copy.homeSections.sectionsLabel} data-testid="home-shortcuts">
            {SHORTCUTS.map((shortcut) => (
              <Press key={shortcut.key} className="quick-action" onClick={() => navigate(shortcut.to)} data-testid={shortcut.testId}>
                <span className="quick-action-icon" aria-hidden="true">
                  <ShortcutIcon kind={shortcut.key} />
                </span>
                <span className="quick-action-label">{copy.homeSections.tabs[shortcut.key]}</span>
                {shortcut.key === "rewards" && readyRewards > 0 ? (
                  <motion.span key={readyRewards} className="quick-action-badge" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 520, damping: 22 }} aria-label={copy.homeSections.readyBadge(readyRewards)} data-testid="home-rewards-badge">
                    {readyRewards}
                  </motion.span>
                ) : null}
              </Press>
            ))}
          </nav>
        </div>

        {/* an order sent from the menu, while the bar still has it (schema 4) */}
        <OpenOrderCard onClosed={() => void feedback.refresh()} />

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

        {/* «Para ti»: the start page itself */}
        <div className="pad home-section" data-testid="home-for-you">
          {usuals.length > 0 ? (
            <Press quiet className="home-usual" onClick={() => navigate("/home/lo-de-siempre")} data-testid="home-usuals">
              <span className="home-usual-thumbs" aria-hidden="true">
                {usuals.slice(0, 3).map(({ item }) => {
                  const visual = visualFor(item);
                  return <img key={item.id} src={visual.kind === "photo" ? visual.photo.src : visual.src} alt="" />;
                })}
              </span>
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="home-usual-ask">{copy.homeSections.usuals.ask}</span>
                <span className="home-usual-names">{usuals.slice(0, 3).map(({ item }) => item.name).join(" · ")}</span>
              </span>
              <span className="home-usual-go" aria-hidden="true">›</span>
            </Press>
          ) : null}
          {/* one quiet ask at a time, under «¿Lo de siempre?»: first their tastes, then their identity */}
          {tasteOn && (account?.tasteAnswers.length ?? 0) === 0 && !tasteBanner ? (
            <AskRow icon="sparkle" title={copy.nudges.tasteTitle} body={copy.nudges.tasteBody} onClick={() => navigate("/gustos")} testId="home-ask-taste" />
          ) : identityOn && account && account.verificationLevel < 2 ? (
            <AskRow icon="shield" title={copy.nudges.identityTitle} body={copy.nudges.identityBody} onClick={() => navigate("/home/verificar")} testId="home-ask-identity" />
          ) : null}
          {/* «Pide y recoge»: the members' benefit, one tap from Home while ordering is on */}
          {orderOn ? (
            <AskRow icon="cup" title={copy.orderLive.togoHomeTitle} body={copy.orderLive.togoHomeBody} onClick={() => navigate("/table")} testId="home-ask-togo" />
          ) : null}
          {nudgeSlot}
          {forYouBody}
        </div>
      </div>

      <RoastFlash />

      <StorePicker open={storesOpen} onClose={() => setStoresOpen(false)} />

      <CounterSheet open={counterOpen} onClose={() => setCounterOpen(false)} />

      {/* a reward spent at the till from the code, or undone by a lead: over the code, which renews itself underneath */}
      <RedeemedSheet receipt={receipt} balance={account.points} onClose={closeReceipt} />

      <ProfileDetailsSheet open={profileOpen} onClose={() => setProfileOpen(false)} />

      <WhySheet open={whyOpen} byAi={byAi} onClose={() => setWhyOpen(false)} onChange={() => { setWhyOpen(false); navigate("/gustos"); }} />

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

function PickCard({ item, price, earns, inOrder, onOpen, onAdd, reason, testPrefix = "" }: { item: MenuItem; price: string; earns: string; inOrder: number; onOpen: () => void; onAdd: () => void; /** «Para ti»: why it is there, over the photograph. */ reason?: string; testPrefix?: string }) {
  const visual = visualFor(item);
  const why = reason ? (
    <span className="tq-reason-glass" data-testid={`${testPrefix}reason-${item.id}`}>{reason}</span>
  ) : null;
  return (
    <div style={{ width: 196, flexShrink: 0, position: "relative" }} data-testid={`${testPrefix}pick-${item.id}`}>
      <Press quiet onClick={onOpen} style={{ width: "100%", textAlign: "left" }}>
        {visual.kind === "photo" ? (
          <LivingPhoto photo={visual.photo} radius={22} style={{ height: 230 }} interactive={false} drift={false}>
            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0) 45%, rgba(27,22,18,0.78))" }} />
            {why}
            <div style={{ position: "absolute", left: 14, right: 14, bottom: 14, color: "#fff" }}>
              <div className="serif" style={{ fontSize: 18, lineHeight: 1.1 }}>{item.name}</div>
              <div style={{ fontSize: 13, marginTop: 4, display: "flex", flexWrap: "wrap", justifyContent: "space-between", columnGap: 8, rowGap: 1, paddingRight: 44 }}>
                <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>{price}</span>{" "}
                <span style={{ color: "#ffd39a", whiteSpace: "nowrap" }}>{earns}</span>
              </div>
            </div>
          </LivingPhoto>
        ) : (
          <div style={{ position: "relative", height: 230, borderRadius: 22, background: "var(--cream)", display: "grid", placeItems: "center", boxShadow: "var(--shadow-card)" }}>
            {why}
            <Product src={visual.src} size={150} />
          </div>
        )}
      </Press>
      <motion.button
        onClick={(event) => {
          event.stopPropagation();
          onAdd();
        }}
        whileTap={{ scale: 0.9 }}
        aria-label={item.name}
        data-testid={`${testPrefix}add-${item.id}`}
        style={{ position: "relative", marginTop: -46, marginLeft: "auto", marginRight: 10, display: "block", width: 36, height: 36, borderRadius: 18, background: inOrder ? "var(--roast)" : "#fff", color: inOrder ? "#fff" : "var(--ink)", fontSize: 18, fontWeight: 500, boxShadow: "0 8px 18px -8px rgba(27,22,18,0.6)" }}
      >
        {inOrder ? inOrder : "+"}
      </motion.button>
    </div>
  );
}

/** The little icon of each page Home opens: a card, a gift, the clock of the history. */
function ShortcutIcon({ kind }: { kind: (typeof SHORTCUTS)[number]["key"] }) {
  const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (kind === "card")
    return (
      <svg {...common}>
        <rect x="2.8" y="5.5" width="18.4" height="13" rx="2.4" />
        <path d="M2.8 9.6h18.4M6.4 15h4.2" />
      </svg>
    );
  if (kind === "rewards")
    return (
      <svg {...common}>
        <rect x="3.5" y="8.5" width="17" height="4" rx="1" />
        <path d="M5 12.5v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7M12 8.5v12" />
        <path d="M12 8.5c-1.6-3.6-5.8-4-5.8-1.6 0 1.6 2.8 1.6 5.8 1.6ZM12 8.5c1.6-3.6 5.8-4 5.8-1.6 0 1.6-2.8 1.6-5.8 1.6Z" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
      <path d="M3.5 4.5v4h4" />
      <path d="M12 8v4.4l2.8 1.8" />
    </svg>
  );
}
