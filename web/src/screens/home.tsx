import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import type { CampaignCard, FeedbackDue, HomePick, RedemptionView, RewardView } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";
import { pointsStillNeeded, storeName } from "@/src/data/program";
import { formatMeters } from "@/src/i18n/strings";

import { clockTime, firstNameOf } from "../core/account";
import type { CourtesyKind } from "../core/courtesy";
import { DAYPART_PICKS, DAYPARTS, daypartOf, resolveItems, type Daypart } from "../core/daypart";
import { estimatedCerezas } from "../core/earn";
import { haptics } from "../core/haptics";
import { feedbackDueNow } from "../core/feedback-prompt";
import { DECLINE, showProfileCard } from "../core/profile-details";
import { bannerDue, bannerShown, localDay, notNow as tasteNotNow, otherSheetShown, sheetDue, sheetShown } from "../core/taste-prompt";
import { resolvePicks } from "../core/taste-visuals";
import { BRAND, PHOTOS, photoSpec, PRODUCT_IMAGES } from "../core/photos";
import { visualFor } from "../core/visuals";
import { useCopy, useLocale } from "../i18n";
import { LivingPhoto } from "../motion/living-photo";
import { Product } from "../motion/product";
import { Roast } from "../motion/roast";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { useFlag } from "../state/config";
import { useFeedback } from "../state/feedback";
import { usePresence } from "../state/presence";
import { useTastePrompt } from "../state/taste-prompt";
import { Carousel } from "../ui/carousel";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Ring } from "../ui/ring";
import { Screen } from "../ui/screen";
import { Segments } from "../ui/segments";
import { Sheet } from "../ui/sheet";
import { Stamps } from "../ui/stamps";
import { ContactSheet } from "./contact-sheet";
import { CounterSheet } from "./counter-sheet";
import { FeedbackSheet } from "./feedback-sheet";
import { MemberCard, QuickActions } from "./home-card";
import { multiplierTimes, progressLine } from "../core/tier";
import { sealCollection } from "../core/seals";
import { HistorySection } from "./home-history";
import { OpenOrderCard } from "./order-status";
import { ProfileDetailsSheet } from "./profile-details";
import { RedeemedSheet } from "./redeemed-sheet";
import { StorePicker } from "./store-picker";
import { TasteBanner, TasteSheet, WhySheet } from "./taste-home";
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

/** The sections of Home, one at a time, like the tabs of a bank app. */
type Section = "forYou" | "now" | "coffees" | "rewards" | "history";

/**
 * What Home remembers while the page lives, and only then: the section open. Never written to
 * storage. The card always comes back with its clean front up: the balance is behind it.
 */
const remembered: { memberId: string | null; section: Section | null } = { memberId: null, section: null };

/**
 * Messages of the house already reported as shown, and the ones the member closed or followed,
 * for as long as this page lives. The server keeps the real count and stops sending a message
 * once its cap is reached or it was closed.
 */
const campaignsShown = new Set<string>();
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
 * The house, by sections. The card first, bank-style (a clean front with ten seals of the Bitácora; the
 * balance and the code on its back), three actions under it (QR, balance, history), what needs attention now (an order at the
 * bar, a reward waiting, a word from the house), and then one section at a time: for you, now, the
 * coffees, the rewards and the history.
 */
export function Home() {
  const copy = useCopy();
  const { date, money, market, lang } = useLocale();
  const navigate = useNavigate();
  const { account, status, dispatch, flash, celebration, redeem, cancelRedemption, loadOlderMovements, track, trackCampaign, justJoined, clearJoined, receipt, closeReceipt, setProfileDetails } = useAccount();
  const catalog = useCatalog();
  const presence = usePresence();
  const walletOn = useFlag("wallet");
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
  const [storesOpen, setStoresOpen] = useState(false);
  const [counterOpen, setCounterOpen] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [, setClosedCount] = useState(0);
  const [greeted, setGreeted] = useState(false);

  // the card: its clean front, or the back with the balance and the code (turned over on request)
  const [flipped, setFlipped] = useState(false);
  // the section open, remembered while the page lives, for this member only
  const [section, setSection] = useState<Section | null>(() => (account && remembered.memberId === account.id ? remembered.section : null));
  useEffect(() => {
    if (!account || remembered.memberId === account.id) return;
    remembered.memberId = account.id;
    remembered.section = null;
    setSection(null);
  }, [account?.id]);

  // «Ahora»: the moment of the day, and the one the member is looking at
  const current = daypartOf(new Date().getHours());
  const [part, setPart] = useState<Daypart>(current);
  const picks = useMemo(() => resolveItems(DAYPART_PICKS[part], catalog.items), [catalog, part]);
  // «Para ti»: the member's own picks, when their answers and the permission allow it (schema 5)
  const forYou = useMemo(() => (account?.personalised ? resolvePicks(account.picks, catalog.items) : []), [account?.personalised, account?.picks, catalog]);
  // schema 6: picks ranked by the AI profile carry their own Spanish reason
  const byAi = forYou.some(({ pick }) => pick.source === "ai");
  const pickReason = (pick: HomePick) => (pick.source === "ai" && pick.note && lang === "es" ? pick.note : reasonText(copy, pick.reason));
  const roasts = useMemo(() => resolveItems(ROASTS, catalog.items), [catalog]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);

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
  const contactDue = justJoined && !!account?.nudges.includes("add_contact");
  const contactOpen = contactDue && greeted;
  const courtesyLive = presence.live && !!presence.courtesy;
  const campaignCard = offered && offered.surface === "home_card" && !courtesyLive ? offered : null;
  const campaignSheet = offered && offered.surface === "sheet" && !contactDue && !counterOpen && !receipt ? offered : null;
  const onScreen = campaignCard ?? campaignSheet;
  // the optional details wait their turn: the slot holds one card, and a new member first sees the house and the contact offer
  // «Déjanos conocerte»: the banner takes the slot when its turn comes (core/taste-prompt.ts), never on the first visit
  const today = localDay(new Date());
  // the optional asks (taste, profile) sit at the head of the first section, not above the card: only seen there
  const firstSection: Section = forYou.length > 0 ? "forYou" : "now";
  const atFirst = (section === null || section === firstSection || (section === "forYou" && forYou.length === 0));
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
  const tasteSheetDue = !!tasteInput && !tasteBanner && !otherSheet && !justJoined && !courtesyLive && sheetDue(tasteInput);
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

  /* ---------- the sections ---------- */

  const sections: { id: Section; label: string }[] = [
    ...(forYou.length > 0 ? [{ id: "forYou" as const, label: copy.homeSections.tabs.forYou }] : []),
    { id: "now", label: copy.homeSections.tabs.now },
    { id: "coffees", label: copy.homeSections.tabs.coffees },
    { id: "rewards", label: copy.homeSections.tabs.rewards },
    { id: "history", label: copy.homeSections.tabs.history },
  ];
  const open: Section = section && sections.some((item) => item.id === section) ? section : sections[0]!.id;

  /** Opens a section. If the bar is stuck at the top (or `bring`), the section starts right under it. */
  const choose = (next: Section, bring = false) => {
    setSection(next);
    remembered.section = next;
    const scroller = scrollRef.current;
    const anchor = anchorRef.current;
    if (!scroller || !anchor) return;
    const top = anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    if (bring) scroller.scrollTo({ top, behavior: "smooth" });
    else if (scroller.scrollTop > top) scroller.scrollTo({ top });
  };

  const toggleBalance = () => {
    haptics.select();
    setFlipped((shown) => !shown);
  };

  /** «Mostrar QR»: the card turns over to its code; once it shows, the code opens full screen for the reader. */
  const showQr = () => {
    haptics.select();
    if (flipped) setCounterOpen(true);
    else setFlipped(true);
  };

  /* ---------- the numbers the screen shows, all from the server ---------- */

  const balance = account.points;
  const next = [...account.rewards].sort((a, b) => a.cost - b.cost).find((reward) => reward.cost > account.points);
  const progress = next ? Math.min(1, balance / next.cost) : 1;
  // the reward that is waiting at the counter has its own card: it is not offered again under it
  const offeredRewards = account.rewards.filter((reward) => reward.id !== account.activeRedemption?.rewardId);
  const affordable = offeredRewards.filter((reward) => account.points >= reward.cost);
  const later = offeredRewards.filter((reward) => account.points < reward.cost);
  const firstName = firstNameOf(account.name);
  const funds = account.balance ?? 0;
  const orderCount = account.order.reduce((sum, line) => sum + line.quantity, 0);
  // Schema 7: the card (Café, Plata, Oro, Negra) replaces the levels; the stamps are a collection of ten.
  const tier = account.tier?.current ?? "cafe";
  const tierLine = account.tier ? progressLine(account.tier, copy.tiers, money, copy.months) : null;
  const seals = sealCollection(account.stamps);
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
        <motion.div key="taste-banner" initial={{ opacity: 0, y: -12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginBottom: 18 }}>
          <TasteBanner onStart={() => navigate("/gustos")} onNotNow={() => taste.update((memory) => tasteNotNow(memory, today, "banner"))} />
        </motion.div>
      ) : profileCard ? (
        <motion.div key="profile-card" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginBottom: 18 }}>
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

  const sectionBody = (): ReactNode => {
    switch (open) {
      case "forYou":
        return (
          <div data-testid="for-you">
            <div className="kicker" style={{ color: "var(--roast)" }}>{copy.taste.forYouKicker}</div>
            <h2 className="serif" style={{ fontSize: 26, margin: "2px 0 0" }} data-testid="for-you-title" data-source={byAi ? "ai" : "rules"}>{byAi ? copy.taste.forYouTitleAi : copy.taste.forYouTitle}</h2>
            <Press quiet onClick={() => setWhyOpen(true)} className="row" style={{ gap: 6, color: "var(--roast)", fontSize: 13, fontWeight: 500, minHeight: 34, marginTop: 2 }} data-testid="for-you-why">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
              {copy.taste.why}
            </Press>
            <Carousel testId="for-you-carousel">{forYou.map(({ item, pick }) => pickCard(item, "for_you", pickReason(pick)))}</Carousel>
          </div>
        );
      case "now":
        return (
          <div data-testid="now">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
              <div>
                <div className="kicker">
                  {copy.homeSections.moments[part]}
                  {part === current ? ` · ${copy.homeSections.momentNow}` : ""}
                </div>
                <h2 className="serif" style={{ fontSize: 26, margin: "2px 0 0" }} data-testid="now-title">{copy.homeSections.momentTitles[part]}</h2>
              </div>
            </div>
            <div className="moment-chips" role="group" aria-label={copy.homeSections.tabs.now}>
              {DAYPARTS.map((id) => (
                <Press key={id} quiet className={id === part ? "chip moment-chip active" : "chip moment-chip"} aria-pressed={id === part} onClick={() => setPart(id)} data-testid={`moment-${id}`}>
                  {id === current ? <span className="now-dot" aria-hidden="true" /> : null}
                  {copy.homeSections.moments[id]}
                </Press>
              ))}
            </div>
            <Carousel key={part} testId="today-carousel">{picks.map((item) => pickCard(item, "today"))}</Carousel>
            {toMenu}
          </div>
        );
      case "coffees":
        return (
          <div data-testid="coffees">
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
        );
      case "rewards":
        return (
          <div data-testid="rewards">
            <h2 className="serif" style={{ fontSize: 26, margin: 0 }}>{copy.homeSections.rewardsTitle}</h2>
            <div style={{ fontSize: 13, color: "var(--smoke)", margin: "4px 0 12px" }}>{copy.home.redeemNote}</div>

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

            {/* the logbook: the level, what it asks for and the stamps so far */}
            <div style={{ marginTop: 28 }} data-testid="logbook">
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
          </div>
        );
      case "history":
        return <HistorySection account={account} loadOlder={loadOlderMovements} />;
    }
  };

  return (
    <Screen testId="home">
      <div className="scroll with-tabs" ref={scrollRef}>
        {/* header */}
        <div className="pad pad-top row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <img src={BRAND.wordmark} alt={copy.brand} style={{ height: 26, width: "auto" }} />
          <div className="row" style={{ gap: 8 }}>
            <AnimatePresence>
              {orderCount > 0 ? (
                <motion.button
                  key="cart"
                  initial={{ scale: 0, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0, opacity: 0 }}
                  onClick={() => navigate("/table")}
                  data-testid="home-order-badge"
                  style={{ height: 40, padding: "0 14px", borderRadius: 20, background: "var(--ink)", color: "#fff", fontSize: 13, fontWeight: 500, boxShadow: "var(--shadow-card)" }}
                >
                  {copy.casa.inOrder(orderCount)}
                </motion.button>
              ) : null}
            </AnimatePresence>
            <button onClick={() => navigate("/settings")} aria-label={copy.casa.settings} data-testid="open-settings" style={{ width: 40, height: 40, borderRadius: 20, overflow: "hidden", display: "grid", placeItems: "center", background: "var(--cream)" }}>
              <span className="serif" style={{ fontSize: 17, color: "var(--roast)" }}>{firstName.slice(0, 1)}</span>
            </button>
          </div>
        </div>

        <div className="pad" style={{ marginTop: 10 }}>
          <div className="kicker">{greeting(copy)}</div>
          <h1 className="serif" style={{ fontSize: 32, margin: "2px 0 0", lineHeight: 1.05 }} data-testid="home-name">{firstName}</h1>
          <Press quiet onClick={() => setStoresOpen(true)} className="row" style={{ marginTop: 4, gap: 8, minHeight: 32 }} data-testid="open-stores">
            <span style={{ width: 8, height: 8, borderRadius: 4, background: presence.nearest?.inside ? "var(--matcha)" : "var(--roast)" }} />
            <span className="serif-italic" style={{ fontSize: 17, color: "var(--roast)" }}>{storeName(account.storeId)}</span>
            <span style={{ color: "var(--smoke)", fontSize: 13 }}>
              {presence.nearest
                ? presence.nearest.inside
                  ? copy.presence.atStore(storeName(presence.nearest.store.id))
                  : copy.presence.distance(formatMeters(presence.nearest.meters), storeName(presence.nearest.store.id))
                : "›"}
            </span>
          </Press>
        </div>

        {/* an order sent from the menu, while the bar still has it (schema 4) */}
        <OpenOrderCard onClosed={() => void feedback.refresh()} />

        {/* the card, bank-style, and what is done with it */}
        <div className="pad" style={{ marginTop: 14 }}>
          <div className="home-top">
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
            <QuickActions balanceShown={flipped} onQr={showQr} onBalance={toggleBalance} onHistory={() => choose("history", true)} />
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
        </div>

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

        {/* the sections: one at a time, under a bar that stays at the top */}
        <div ref={anchorRef} aria-hidden="true" style={{ height: 0, marginTop: 14 }} />
        <div className="pad home-tabs">
          <Segments items={sections} value={open} onChange={(id) => choose(id)} label={copy.homeSections.sectionsLabel} testId="home-sections" />
        </div>
        <motion.div
          key={open}
          className="pad home-section"
          role="tabpanel"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 300, damping: 30 }}
          data-testid={`home-section-${open}`}
        >
          {open === firstSection ? nudgeSlot : null}
          {sectionBody()}
        </motion.div>
      </div>

      <AnimatePresence>
        {flash ? (
          <motion.div key={flash.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} style={{ position: "absolute", inset: 0, zIndex: 50, background: "rgba(27,22,18,0.92)", display: "grid", placeItems: "center" }} data-testid="roast-flash">
            <Roast compact duration={flash.kind === "level" ? 2.2 : 1.4} line={flash.kind === "level" ? (account.tier ? copy.tiers.upNote(copy.tiers.names[account.tier.current]) : copy.notes.levelUp(copy.levels[account.earnedLevel].name)) : copy.cups.pour} />
          </motion.div>
        ) : null}
      </AnimatePresence>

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

      {/* once, right after the account is created: a way to get it back */}
      <ContactSheet open={contactOpen} onClose={clearJoined} />

      {/* a message of the house that opens once on arrival */}
      <Sheet open={campaignSheet !== null} onClose={() => (campaignSheet ? closeCampaign(campaignSheet, "dismissed") : undefined)} kicker={campaignSheet?.content.kicker || copy.campaign.kicker} title={campaignSheet?.content.title}>
        {campaignSheet ? (
          <div data-testid="campaign-sheet">
            <div style={{ fontSize: 15, color: "var(--smoke)", lineHeight: 1.45 }}>{campaignSheet.content.body}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
              <Press className="ink-button" onClick={() => closeCampaign(campaignSheet, "tapped")} data-testid="campaign-cta">
                {campaignSheet.content.ctaLabel || copy.campaign.ok}
              </Press>
              <Press className="ghost-button" onClick={() => closeCampaign(campaignSheet, "dismissed")} data-testid="campaign-dismiss">
                {copy.campaign.later}
              </Press>
            </div>
          </div>
        ) : null}
      </Sheet>
    </Screen>
  );
}

function visualForCourtesy(kind: CourtesyKind) {
  return kind === "firstVisit" ? photoSpec("espresso.jpg") : photoSpec("filter.jpg");
}

/** The reward that is waiting at the counter: what it is, until when, how to show it and how to give it up. */
function HeldReward({ redemption, until, busy, onShow, onCancel }: { redemption: RedemptionView; until: string; busy: boolean; onShow: () => void; onCancel: () => void }) {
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

function PickCard({ item, price, earns, inOrder, onOpen, onAdd, reason, testPrefix = "" }: { item: MenuItem; price: string; earns: string; inOrder: number; onOpen: () => void; onAdd: () => void; /** «Para ti»: why it is there, over the photograph. */ reason?: string; testPrefix?: string }) {
  const visual = visualFor(item);
  const why = reason ? (
    <span className="tq-reason-glass" data-testid={`${testPrefix}reason-${item.id}`}>{reason}</span>
  ) : null;
  return (
    <div style={{ width: 196, flexShrink: 0, position: "relative" }} data-testid={`${testPrefix}pick-${item.id}`}>
      <Press quiet onClick={onOpen} style={{ width: "100%", textAlign: "left" }}>
        {visual.kind === "photo" ? (
          <LivingPhoto photo={visual.photo} radius={22} style={{ height: 230 }} interactive={false}>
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
        <Press onClick={onRedeem} disabled={busy} data-testid={`redeem-${reward.id}`} style={{ background: "var(--ink)", color: "#fff", borderRadius: 999, padding: "9px 16px", fontSize: 14, fontWeight: 500, opacity: busy ? 0.6 : 1 }}>
          {busy ? copy.redeem.working : copy.home.redeem}
        </Press>
      ) : null}
    </div>
  );
}
