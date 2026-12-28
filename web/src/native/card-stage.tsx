import { cardCode } from "../core/account";
import { useEffect, useRef, useState } from "react";

import type { CardBox, CardShape, CardSide } from "@/src/contract/native";
import { TIERS, type Tier } from "@/src/data/rules";

import { useCopy, useLocale } from "../i18n";
import { CARD_TONE, CardFrontContent } from "../screens/home-card";
import "../screens/home.css";
import { useAccount } from "../state/account";
import { Press } from "../ui/press";
import { Stamps } from "../ui/stamps";
import { TierBack, TierSurface } from "../ui/tier-card";
import { native, onNative, toNative } from "./bridge";
import "./card-stage.css";

/**
 * `/tarjeta/foto` (`CARD_STAGE_PATH`): the member's card alone, edge to edge, for the phone's widget.
 * The app for iPhone and Android loads this page in a hidden web view the size of the card, waits for
 * `card-stage-ready`, and photographs it; then asks for the other side (`card-side`). So the widget
 * shows the web's own card: the same material, fonts, colours and seals as Home.
 *
 * The back is Home's back with one difference: the counter's code changes every few minutes, so a
 * photograph of it would stop working. On the same white panel the widget shows the house's blue seal
 * and «Toca para abrir tu código», and a tap there opens the live code in the app.
 */
/**
 * Development only: `?muestra=oro:6` draws the front of that card with that many seals, signed in or
 * not. With `&forma=franja` it draws the Wallet band instead, the page's size: the card's front
 * below its top row (the material, the engraved seal, the ten seals), because the pass draws the
 * top row itself (the wordmark and the card's name, on the card's colour) and the two together
 * make the card, edge to edge. `api/scripts/wallet-strips.mjs` photographs these for the Apple
 * strip and the Google hero image.
 */
function sampleOf(search: string): { tier: Tier; stamps: number } | null {
  if (!import.meta.env.DEV) return null;
  const [tier, stamps] = (new URLSearchParams(search).get("muestra") ?? "").split(":");
  if (!(TIERS as readonly string[]).includes(tier ?? "")) return null;
  return { tier: tier as Tier, stamps: Math.max(0, Number(stamps) || 0) };
}

export function CardStage() {
  const copy = useCopy();
  const { date } = useLocale();
  const { account, status } = useAccount();
  const [side, setSide] = useState<CardSide>(() => (new URLSearchParams(window.location.search).get("lado") === "back" ? "back" : "front"));
  const card = useRef<HTMLDivElement>(null);
  const [shape, setShape] = useState<CardShape | "strip">(() => {
    const forma = new URLSearchParams(window.location.search).get("forma");
    return forma === "cuadro" ? "square" : forma === "franja" && import.meta.env.DEV ? "strip" : "card";
  });
  const [sample] = useState(() => sampleOf(window.location.search));

  useEffect(
    () =>
      onNative((message) => {
        if (message.type !== "card-side") return;
        setSide(message.side);
        if (message.shape) setShape(message.shape);
      }),
    [],
  );

  useEffect(() => {
    if (status === "loading" && !sample) return;
    if (!account && !sample) {
      toNative({ type: "card-stage-empty" });
      return;
    }
    let cancelled = false;
    void (async () => {
      await document.fonts.ready;
      // two frames for the layout, and a moment for the masks (logo, seals) to paint
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise((resolve) => setTimeout(resolve, 450));
      const element = card.current;
      if (cancelled || !element) return;
      const box = element.getBoundingClientRect();
      const part = (selector: string): CardBox | null => {
        const found = element.querySelector(selector)?.getBoundingClientRect();
        if (!found || !box.width) return null;
        return { x: (found.left - box.left) / box.width, y: (found.top - box.top) / box.height, width: found.width / box.width, height: found.height / box.height };
      };
      toNative({
        type: "card-stage-ready",
        side,
        shape: shape === "strip" ? "card" : shape,
        tier: sample?.tier ?? account?.tier?.current ?? "cafe",
        qr: side === "back" ? part(".tier-back__qr") : null,
        flip: side === "back" ? part(".tier-back__flip") : null,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [account, sample, shape, side, status]);

  const square = shape === "square" ? " card-stage__card--square" : shape === "strip" ? " card-stage__card--strip" : "";

  if (sample) {
    return (
      <div className="card-stage" data-testid="card-stage" data-side="front">
        <div ref={card} className={`member-card card-face card-stage__card${square}`} data-tier={sample.tier} data-tone={CARD_TONE[sample.tier]} data-testid="card-stage-front">
          <CardFrontContent label={copy.tiers.names[sample.tier]} stamps={sample.stamps} />
        </div>
      </div>
    );
  }
  if (!account) return null;
  const tier = account.tier?.current ?? "cafe";
  const label = copy.tiers.names[tier];
  const flip = (
    <Press quiet className="tier-back__flip" tabIndex={-1} aria-hidden="true" data-testid="card-stage-flip">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
        <path d="M3.5 4.5v4h4" />
      </svg>
    </Press>
  );

  return (
    <div className="card-stage" data-testid="card-stage" data-side={side} data-native={native ? "1" : "0"}>
      <div ref={card} className={`member-card card-face card-stage__card${square}`} data-tier={tier} data-tone={CARD_TONE[tier]} data-testid={`card-stage-${side}`}>
        {side === "front" ? (
          <CardFrontContent label={label} stamps={account.stamps} />
        ) : shape === "square" ? (
          <>
            <TierSurface />
            <div className="card-stage__back">
              <span className="card-stage__head">
                <span className="tier-back__tier">{label}</span>
                {flip}
              </span>
              <span className="card-stage__balance">
                <span className="tier-back__label">{copy.homeSections.balanceLabel}</span>
                <span className="tier-back__number">{account.points.toLocaleString("es-CO")}</span>
                <span className="tier-back__unit">{copy.home.pointsLabel}</span>
              </span>
              <span className="tier-back__qr card-stage__panel">
                <span className="card-stage__qr-seal">
                  <Stamps stamps={1} total={1} fluid label={copy.nativeShell.widgetQr} testId="card-stage-seal" />
                </span>
                <span>{copy.nativeShell.widgetQr}</span>
              </span>
            </div>
          </>
        ) : (
          <>
            <TierSurface />
            <TierBack
              tierLabel={label}
              balanceLabel={copy.homeSections.balanceLabel}
              amount={<span className="tier-back__number">{account.points.toLocaleString("es-CO")}</span>}
              unit={copy.home.pointsLabel}
              name={account.name}
              cedula={cardCode(account)}
              since={copy.homeSections.memberSince(date(account.createdAt))}
              action={flip}
              qr={
                <span className="tier-back__qr">
                  <span className="tier-back__qr-code tier-back__qr-wait card-stage__qr">
                    <span className="card-stage__qr-seal">
                      <Stamps stamps={1} total={1} fluid label={copy.nativeShell.widgetQr} testId="card-stage-seal" />
                    </span>
                    <span>{copy.nativeShell.widgetQr}</span>
                  </span>
                </span>
              }
            />
          </>
        )}
      </div>
    </div>
  );
}
