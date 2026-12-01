import { useReducedMotion } from "motion/react";
import { useCallback, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

import type { Tier } from "@/src/data/rules";

import { useCopy } from "../i18n";
import { Press } from "./press";
import { Stamps } from "./stamps";
import "./tier-card.css";

/**
 * The member's card in its four materials (schema 7): Café, Plata, Oro and Negra.
 *
 * `TierCardFace` draws one side, at credit-card proportions (85,6 × 54), and scales every
 * measure with its own width (container units), so the same face works as the big card of Home or
 * «Tu tarjeta» and as a miniature:
 *   - front: the Libertario wordmark, the card's name, and a row of exactly ten seals of the house
 *     (blue when earned, faded coffee when not). Nothing else.
 *   - back: the member's name (embossed), the masked cedula, the cerezas, «Miembro desde» and the
 *     QR (any node passed as `qr`; without it, the house's seal and a line saying where the code is).
 * `TierCard` holds both faces and flips them with a 3D turn on tap (a cross-fade with reduced
 * motion), with a gentle light that follows the pointer and, on Oro and Negra, sweeps by itself.
 *
 * The materials are CSS variables per tier in `tier-card.css` (`--tier-material`, `--tier-ink`,
 * `--tier-foil`, `--tier-edge`…); `data-tier` on the face selects them.
 */

export type TierCardSide = "front" | "back";

export type TierCardFaceProps = {
  tier: Tier;
  side: TierCardSide;
  /** Front: seals earned, 0 to 10 (the row always has ten). */
  seals?: number;
  /** Back. */
  name?: string;
  cedulaMasked?: string;
  cerezas?: number;
  /** ISO instant the account was made: «Miembro desde 2026». */
  memberSince?: string;
  /** Back: the counter QR (e.g. `<Qr value={token} />`). */
  qr?: ReactNode;
  /** `mini`: a miniature (bigger name of the card, no back). */
  size?: "full" | "mini";
  /** A card the member has not reached: a quiet lock over the same material. */
  locked?: boolean;
  /** The card's name as printed (defaults to the copy's). */
  tierLabel?: string;
  className?: string;
  style?: CSSProperties;
  testId?: string;
};

const SEALS = 10;

/** The rosette of the seal, as on the logbook's seals: a circle with ten soft scallops. */
/** The engraved seal: the official mark (ui/stamps SEAL_MASK), pressed into the card's material. */
function Emblem({ className }: { className: string }) {
  return (
    <span className={className} aria-hidden="true">
      <span className="tier-card__engrave-light" />
      <span className="tier-card__engrave-dark" />
    </span>
  );
}

function LockGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="tier-card__lock-glyph">
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2.4" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </svg>
  );
}

export function TierCardFace({
  tier,
  side,
  seals = 0,
  name,
  cedulaMasked,
  cerezas,
  memberSince,
  qr,
  size = "full",
  locked = false,
  tierLabel,
  className,
  style,
  testId,
}: TierCardFaceProps) {
  const copy = useCopy();
  const t = copy.tiers;
  const label = tierLabel ?? t.names[tier];
  const filled = Math.max(0, Math.min(SEALS, Math.floor(seals)));
  const classes = ["tier-card", className].filter(Boolean).join(" ");
  return (
    <div
      className={classes}
      data-tier={tier}
      data-side={side}
      data-size={size}
      data-locked={locked ? "1" : "0"}
      style={style}
      data-testid={testId ?? `tier-card-${tier}-${side}`}
      role="img"
      aria-label={side === "front" ? `${t.card(label)} · ${t.seals(filled)}` : `${t.card(label)} · ${name ?? ""}`}
    >
      <span className="tier-card__material" aria-hidden="true" />
      <span className="tier-card__texture" aria-hidden="true" />
      {side === "front" ? (
        <>
          <Emblem className="tier-card__watermark" />
          <div className="tier-card__top">
            <span className="tier-card__wordmark" aria-hidden="true" />
            <span className="tier-card__name">{label}</span>
          </div>
          <div className="tier-card__seals">
            <Stamps stamps={filled} total={SEALS} fluid label={t.seals(filled)} testId={`tier-card-${tier}-seals`} />
          </div>
        </>
      ) : (
        <TierBack
          tierLabel={label}
          balanceLabel={t.cerezas}
          amount={<span className="tier-back__number">{typeof cerezas === "number" ? cerezas.toLocaleString("es-CO") : "—"}</span>}
          name={name ?? ""}
          cedula={cedulaMasked}
          since={memberSince ? t.memberSince(memberSince.slice(0, 4)) : undefined}
          qr={
            qr ? (
              <span className="tier-back__qr">{qr}</span>
            ) : (
              <span className="tier-back__qr" data-empty="1">
                <Emblem className="tier-back__seal" />
                <span className="tier-back__qr-note">{t.codeAtHome}</span>
              </span>
            )
          }
        />
      )}
      {locked ? (
        <span className="tier-card__lock" aria-hidden="true">
          <LockGlyph />
        </span>
      ) : null}
      <span className="tier-card__sheen" aria-hidden="true" />
      <span className="tier-card__edge" aria-hidden="true" />
    </div>
  );
}

/**
 * The material's layers without a layout: the texture, the light sweep and the metallic edge. For a
 * card drawn elsewhere (the Home card, `screens/home-card.tsx`) whose element carries `data-tier`
 * and paints `--tier-material` as its background: one material for every card of the app.
 */
export function TierSurface() {
  return (
    <>
      <span className="tier-card__texture" aria-hidden="true" />
      <span className="tier-card__sheen" aria-hidden="true" />
      <span className="tier-card__edge" aria-hidden="true" />
    </>
  );
}

export type TierBackProps = {
  /** The card's name, etched small at the top («CAFÉ»). */
  tierLabel: string;
  /** Top-right of the head (Home: the button that turns the card back over). */
  action?: ReactNode;
  balanceLabel: string;
  /** The balance; wrap the figure in `.tier-back__number` for the metal. */
  amount: ReactNode;
  /** Beside the figure, small («cerezas»). */
  unit?: string;
  name: string;
  cedula?: string;
  since?: string;
  /** The code panel: a `.tier-back__qr` element. */
  qr: ReactNode;
  testIds?: { balance?: string; name?: string; cedula?: string; since?: string };
};

/**
 * The reverse of the card, as on a metal card: the card's name and the balance etched in the
 * card's metal, the holder in raised capitals at the foot, and the code printed on a small inlaid
 * panel. No stripe, no boxes: the same material as the front. Shared by Home (`home-card.tsx`) and
 * `TierCardFace`; it fills a face whose element carries `data-tier` (container units of the face).
 */
export function TierBack({ tierLabel, action, balanceLabel, amount, unit, name, cedula, since, qr, testIds = {} }: TierBackProps) {
  return (
    <div className="tier-back">
      <div className="tier-back__head">
        <span className="tier-back__tier">{tierLabel}</span>
        {action}
      </div>
      <div className="tier-back__balance">
        <span className="tier-back__label">{balanceLabel}</span>
        <span className="tier-back__amount" data-testid={testIds.balance}>
          {amount}
          {unit ? <span className="tier-back__unit">{unit}</span> : null}
        </span>
      </div>
      <div className="tier-back__holder">
        <span className="tier-back__name" data-testid={testIds.name}>{name}</span>
        <span className="tier-back__meta">
          {cedula ? <span data-testid={testIds.cedula}>{cedula}</span> : null}
          {since ? <span data-testid={testIds.since}>{since}</span> : null}
        </span>
      </div>
      {qr}
    </div>
  );
}

/** The engraved seal of the house, as the front's watermark (`.tier-card__watermark`). */
export function TierWatermark({ className = "tier-card__watermark" }: { className?: string }) {
  return <Emblem className={className} />;
}

/** The Libertario wordmark in the card's metal (`--tier-foil`), sized by the card's width. */
export function TierWordmark({ className = "tier-card__wordmark" }: { className?: string }) {
  return <span className={className} role="img" aria-label="Libertario" />;
}

export type TierCardProps = Omit<TierCardFaceProps, "side" | "size" | "testId"> & {
  /** Controlled side; leave out to let the card keep its own. */
  side?: TierCardSide;
  defaultSide?: TierCardSide;
  onSideChange?: (side: TierCardSide) => void;
  /** False: a still card (no flip on tap). */
  flippable?: boolean;
  testId?: string;
};

/** Both faces of the card, flipped on tap. Light follows the pointer; nothing moves with reduced motion. */
export function TierCard({ side: controlled, defaultSide = "front", onSideChange, flippable = true, testId = "tier-card", ...face }: TierCardProps) {
  const copy = useCopy();
  const reduced = useReducedMotion() ?? false;
  const [own, setOwn] = useState<TierCardSide>(defaultSide);
  const side = controlled ?? own;
  const root = useRef<HTMLDivElement>(null);

  const flip = useCallback(() => {
    if (!flippable) return;
    const next: TierCardSide = side === "front" ? "back" : "front";
    if (controlled === undefined) setOwn(next);
    onSideChange?.(next);
  }, [controlled, flippable, onSideChange, side]);

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const element = root.current;
    if (!element || reduced || event.pointerType === "touch") return;
    const box = element.getBoundingClientRect();
    element.style.setProperty("--tier-px", ((event.clientX - box.left) / box.width).toFixed(3));
    element.style.setProperty("--tier-py", ((event.clientY - box.top) / box.height).toFixed(3));
    element.dataset.pointer = "1";
  };
  const onLeave = () => {
    const element = root.current;
    if (!element) return;
    element.style.removeProperty("--tier-px");
    element.style.removeProperty("--tier-py");
    delete element.dataset.pointer;
  };

  const faces = (
    <div className="tier-flip__tilt">
      <div className="tier-flip__inner">
        <TierCardFace {...face} side="front" className="tier-flip__face tier-flip__front" testId={`${testId}-front`} />
        <TierCardFace {...face} side="back" className="tier-flip__face tier-flip__back" testId={`${testId}-back`} />
      </div>
    </div>
  );

  return (
    <div ref={root} className="tier-flip" data-side={side} data-reduced={reduced ? "1" : "0"} data-tier={face.tier} onPointerMove={onMove} onPointerLeave={onLeave} data-testid={testId}>
      {flippable ? (
        <Press quiet type="button" className="tier-flip__button" onClick={flip} aria-label={`${copy.tiers.flip} · ${side === "front" ? copy.tiers.back : copy.tiers.front}`} aria-pressed={side === "back"} data-testid={`${testId}-flip`}>
          {faces}
        </Press>
      ) : (
        <div className="tier-flip__button">{faces}</div>
      )}
    </div>
  );
}
