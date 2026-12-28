import { AnimatePresence, motion, useReducedMotion, useTransform } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { Tier } from "@/src/data/rules";

import { haptics } from "../core/haptics";
import { completedNow, SEALS_PER_COLLECTION, sealCollection } from "../core/seals";
import { useCopy } from "../i18n";
import { Celebrate } from "../motion/celebrate";
import { useTilt } from "../motion/tilt";
import { useAccount } from "../state/account";
import { useCounterToken } from "../state/counter-token";
import { Counter } from "../ui/counter";
import { Press } from "../ui/press";
import { Qr } from "../ui/qr";
import { Stamps } from "../ui/stamps";
import { TierBack, TierSurface, TierWatermark, TierWordmark } from "../ui/tier-card";

/**
 * The material of the card (schema 7): Café, Plata, Oro, Negra, the card the member holds
 * (`account.tier.current`). A tier is only a look: its material is the set of `--tier-*` variables
 * of `ui/tier-card.css` (shared with «Tu tarjeta»), mapped to the card's own in `home.css`; its tone
 * says whether the card is dark or light.
 */
export type CardTier = Tier;

export const CARD_TONE: Record<CardTier, "dark" | "light"> = { cafe: "dark", plata: "light", oro: "light", negra: "dark" };

type CardProps = {
  name: string;
  code: string;
  points: number;
  /** «30 nov 2026». */
  memberSince: string;
  /** «Tu Brújula · Rumbo». */
  label: string;
  /** Every live stamp of the member; the front shows them ten at a time. */
  stamps: number;
  /** The back is showing: name, balance, the member and the code for the counter. */
  flipped: boolean;
  onFlip: (flipped: boolean) => void;
  /** The code, full screen, for the reader. */
  onOpenQr: () => void;
  /** The look of the card; «Café» until the tiers exist. */
  tier?: CardTier;
};

/**
 * The house card, both sides. The front is clean: the logo, the level and ten round seals of
 * Libertario (blue: a stamp earned; the faded seal: still to come). A tap turns it over, in 3D (a
 * cross-fade when the phone asks for less motion), to the back: the balance, the member and the code
 * for the counter, renewed while it shows. Every colour comes from the tier's CSS variables.
 */
export function MemberCard({ name, code, points, memberSince, label, stamps, flipped, onFlip, onOpenQr, tier = "cafe" }: CardProps) {
  const copy = useCopy();
  const reduced = useReducedMotion();
  const tilt = useTilt<HTMLDivElement>(8);
  const sheenX = useTransform(tilt.px, (v) => `${v * 100}%`);
  const sheenY = useTransform(tilt.py, (v) => `${v * 100}%`);
  const tone = CARD_TONE[tier];
  const { watchCounter } = useAccount();
  const { view } = useCounterToken(flipped);

  // the code on the back is the counter's code: while it shows, the house is asked often
  useEffect(() => {
    if (!flipped) return;
    return watchCounter();
  }, [flipped, watchCounter]);

  // the stamp that closes a collection: beans burst over the card
  const before = useRef(stamps);
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    if (completedNow(before.current, stamps)) setBurst((n) => n + 1);
    before.current = stamps;
  }, [stamps]);

  const flip = (next: boolean) => {
    haptics.select();
    onFlip(next);
  };
  const turn = reduced ? {} : { rotateY: flipped ? 180 : 0 };
  const spring = { type: "tween" as const, duration: 0.62, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <motion.div ref={tilt.ref} className="card-flip" style={{ transformPerspective: 1100, rotateX: tilt.rotateX, rotateY: tilt.rotateY }} data-testid="member-card" data-flipped={flipped ? "1" : "0"} data-tier={tier}>
      <motion.div className="card-flip-inner" initial={false} animate={turn} transition={spring}>
        {/* the front: clean */}
        <motion.button
          className="member-card card-face"
          data-tier={tier}
          data-tone={tone}
          aria-label={copy.homeSections.cardFront}
          aria-hidden={flipped}
          tabIndex={flipped ? -1 : 0}
          onClick={() => flip(true)}
          whileTap={{ scale: 0.985 }}
          initial={false}
          animate={reduced ? { opacity: flipped ? 0 : 1 } : { opacity: 1 }}
          style={{ pointerEvents: flipped ? "none" : "auto" }}
          data-testid="card-front"
        >
          <CardFrontContent
            label={label}
            stamps={stamps}
            wave={burst}
            sheen={<motion.span aria-hidden="true" className="member-card-sheen" style={{ ["--mx" as string]: sheenX, ["--my" as string]: sheenY }} />}
          />
        </motion.button>

        {/* the back: the balance, the member and the code */}
        <motion.div
          className="member-card card-face card-back"
          data-tier={tier}
          data-tone={tone}
          aria-hidden={!flipped}
          onClick={() => flip(false)}
          initial={false}
          animate={reduced ? { opacity: flipped ? 1 : 0 } : { opacity: 1 }}
          style={{ pointerEvents: flipped ? "auto" : "none", ...(reduced ? {} : { transform: "rotateY(180deg)" }) }}
          data-testid="card-back"
        >
          <TierSurface />
          <TierBack
            tierLabel={label}
            balanceLabel={copy.homeSections.balanceLabel}
            amount={flipped ? <Counter value={points} className="tier-back__number" /> : <span className="tier-back__number">•••</span>}
            unit={copy.home.pointsLabel}
            name={name}
            cedula={code}
            since={copy.homeSections.memberSince(memberSince)}
            testIds={{ balance: "card-balance", name: "card-name", cedula: "card-cedula", since: "card-since" }}
            action={
              <Press
                quiet
                className="tier-back__flip"
                aria-label={copy.homeSections.flipBack}
                tabIndex={flipped ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation();
                  flip(false);
                }}
                data-testid="card-flip-back"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
                  <path d="M3.5 4.5v4h4" />
                </svg>
              </Press>
            }
            qr={
              <Press
                quiet
                className="tier-back__qr"
                aria-label={copy.homeSections.qrHint}
                tabIndex={flipped ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation();
                  haptics.select();
                  onOpenQr();
                }}
                data-testid="card-qr"
                data-state={view.kind}
              >
                <AnimatePresence mode="wait" initial={false}>
                  {view.kind === "ready" ? (
                    <motion.span key={view.token} className="tier-back__qr-code" initial={{ opacity: 0 }} animate={{ opacity: view.stale ? 0.55 : 1 }} exit={{ opacity: 0 }}>
                      <Qr value={view.token} size={92} plain />
                    </motion.span>
                  ) : (
                    <motion.span key={view.kind} className="tier-back__qr-code tier-back__qr-wait" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                      {view.kind === "offline" ? copy.counter.offlineTitle : ""}
                    </motion.span>
                  )}
                </AnimatePresence>
              </Press>
            }
          />
        </motion.div>
      </motion.div>
      <Celebrate trigger={burst} />
    </motion.div>
  );
}

type FrontProps = {
  /** The card's name as printed («Café»). */
  label: string;
  /** Every live stamp of the member; the front shows them ten at a time. */
  stamps: number;
  /** Grows when a collection is completed: the seals bounce. */
  wave?: number;
  /** Home's light that follows the tilt, between the material and the seal. */
  sheen?: ReactNode;
};

/**
 * The front's content, inside a `.member-card` face: the material (schema 7, `ui/tier-card.css`),
 * the engraved seal, the logo, the card's name, and ten round seals with their caption. Home draws it
 * and so does the phone's widget (`native/card-stage.tsx`): one card.
 */
export function CardFrontContent({ label, stamps, wave = 0, sheen }: FrontProps) {
  const copy = useCopy();
  const seals = sealCollection(stamps);
  const caption = seals.complete
    ? copy.homeSections.collectionDone(seals.collection)
    : seals.collection > 1
      ? `${copy.homeSections.collection(seals.collection)} · ${copy.homeSections.sealsOf(seals.filled, SEALS_PER_COLLECTION)}`
      : copy.homeSections.sealsOf(seals.filled, SEALS_PER_COLLECTION);
  return (
    <>
      <TierSurface />
      {sheen}
      <TierWatermark />
      <span className="card-row">
        <TierWordmark />
        <span className="tier-card__name" data-testid="card-level">{label}</span>
      </span>
      <span className="card-seals">
        <Stamps stamps={seals.filled} total={SEALS_PER_COLLECTION} fluid label={copy.homeSections.sealsAria(seals.filled, SEALS_PER_COLLECTION)} wave={wave} />
        <motion.span key={caption} className="card-seals-caption card-soft" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} data-testid="card-seals-caption" data-complete={seals.complete ? "1" : "0"}>
          {caption}
        </motion.span>
      </span>
    </>
  );
}

type ActionsProps = {
  balanceShown: boolean;
  onQr: () => void;
  onBalance: () => void;
  /** «Niveles»: to «Tu tarjeta», the levels and what each one gives. Left out, the row has two actions (one card, 15-Dec). */
  onLevels?: () => void;
};

/** Three things a member does with the card, like a bank's quick actions. */
export function QuickActions({ balanceShown, onQr, onBalance, onLevels }: ActionsProps) {
  const copy = useCopy();
  return (
    <div className={onLevels ? "quick-actions" : "quick-actions two"} role="group" aria-label={copy.homeSections.actions} data-testid="quick-actions">
      <Press className="quick-action" onClick={onQr} data-testid="action-qr">
        <span className="quick-action-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.4" />
            <rect x="14" y="3.5" width="6.5" height="6.5" rx="1.4" />
            <rect x="3.5" y="14" width="6.5" height="6.5" rx="1.4" />
            <path d="M14 14h2.6v2.6H14zM18.6 14h1.9M14 19.2v1.3M17.3 18.6h3.2v1.9" />
          </svg>
        </span>
        <span className="quick-action-label">{copy.homeSections.showQr}</span>
      </Press>
      <Press className={balanceShown ? "quick-action on" : "quick-action"} onClick={onBalance} aria-pressed={balanceShown} data-testid="action-balance">
        <span className="quick-action-icon" aria-hidden="true">
          {balanceShown ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3l18 18" />
              <path d="M10.6 5.2A9.9 9.9 0 0 1 12 5c5.4 0 9 5.2 9.6 7-.3.8-1.1 2.3-2.5 3.7M6.6 6.7C4.4 8.1 2.9 10.2 2.4 12c.6 1.8 4.2 7 9.6 7 1.8 0 3.4-.6 4.7-1.4" />
              <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
            </svg>
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2.4 12C3 10.2 6.6 5 12 5s9 5.2 9.6 7c-.6 1.8-4.2 7-9.6 7s-9-5.2-9.6-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          )}
        </span>
        <span className="quick-action-label">{balanceShown ? copy.homeSections.hideBalance : copy.homeSections.showBalance}</span>
      </Press>
      {onLevels ? (
      <Press className="quick-action" onClick={onLevels} data-testid="action-levels">
        <span className="quick-action-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 19.5h16" />
            <path d="M6 16.5v-3M10 16.5v-6M14 16.5V7.5M18 16.5V4.5" />
          </svg>
        </span>
        <span className="quick-action-label">{copy.homeSections.levels}</span>
      </Press>
      ) : null}
    </div>
  );
}
