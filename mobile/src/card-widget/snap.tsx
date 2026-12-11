import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { captureRef } from "react-native-view-shot";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { CARD_STAGE_PATH, NATIVE_EVENT, type CardShape, type CardSide, type FromNative, type ToNative } from "../../../src/contract/native";
import { appUrl } from "../config";
import { CARD_RATIO, clearCard, publishCard, publishedKey, type Face, type Shots } from "./store";

/**
 * Photographs the member's card for the home-screen widget. When the page says the card changed
 * (`card-changed`), a web view the size of the card opens the card stage (`/tarjeta/foto`, the web's
 * own card, signed in with the same cookie) behind the app, out of sight. Each time the stage says a
 * side is drawn (`card-stage-ready`) the view is photographed: the whole card, front and back (the
 * medium widget), then the square, front and back (the small one), in a view the small widget's size.
 * Then the web view goes away and the widgets get the four photographs (`store.tsx`).
 */
export type CardSnapHandle = { request(key: string | null): void };

type Job = { key: string; id: number };

const GIVE_UP_MS = 30_000;

/** The square's side, in points: about a small widget's, so its type reads at that size. */
const SQUARE = 170;

/** The four photographs, in order. */
const STEPS: { shape: CardShape; side: CardSide }[] = [
  { shape: "card", side: "front" },
  { shape: "card", side: "back" },
  { shape: "square", side: "front" },
  { shape: "square", side: "back" },
];

/** Development only: what the photographer is doing, in Metro's console. */
function log(...parts: unknown[]) {
  if (__DEV__) console.log("[card-widget]", ...parts);
}

export const CardSnap = forwardRef<CardSnapHandle, { bootScript: string }>(function CardSnap({ bootScript }, ref) {
  const { width } = useWindowDimensions();
  const [job, setJob] = useState<Job | null>(null);
  const [shape, setShape] = useState<CardShape>("card");
  const size = shape === "square" ? { width: SQUARE, height: SQUARE } : { width: Math.round(width), height: Math.round(width / CARD_RATIO) };
  const frame = useRef<View>(null);
  const web = useRef<WebView>(null);
  // the card the widgets already hold: a cold start with the same card takes no photograph
  const done = useRef<string | null>(publishedKey());
  const shots = useRef<Partial<Record<CardShape, Face>>>({});
  const step = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finish = useCallback((ok: boolean) => {
    if (!ok) log("gave up");
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!ok) done.current = null;
    setJob(null);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      request(key) {
        log("request", key === null ? "signed out" : key === done.current ? "unchanged" : "new card");
        if (key === null) {
          done.current = null;
          finish(true);
          void clearCard().catch(() => {});
          return;
        }
        if (key === done.current) return;
        done.current = key;
        shots.current = {};
        step.current = 0;
        setShape("card");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => finish(false), GIVE_UP_MS);
        setJob({ key, id: Date.now() });
      },
    }),
    [finish],
  );

  const show = (side: CardSide, shape: CardShape) => {
    const detail = JSON.stringify({ type: "card-side", side, shape } satisfies FromNative);
    web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(NATIVE_EVENT)}, { detail: ${detail} })); true;`);
  };

  const onMessage = async (event: WebViewMessageEvent) => {
    let message: ToNative;
    try {
      message = JSON.parse(event.nativeEvent.data) as ToNative;
    } catch {
      return;
    }
    if (message.type === "card-stage-empty" || message.type === "card-stage-ready") log(message.type, "side" in message ? message.side : "");
    if (message.type === "card-stage-empty") return finish(false);
    if (message.type !== "card-stage-ready") return;
    const want = STEPS[step.current];
    if (!want || message.shape !== want.shape || message.side !== want.side) return;
    try {
      const image = await captureRef(frame, { format: "png", quality: 1, result: "tmpfile" });
      const face = (shots.current[want.shape] ??= { qr: null });
      face[want.side] = image;
      if (want.side === "back") face.qr = message.qr;
      step.current += 1;
      const next = STEPS[step.current];
      if (next) {
        // a new shape resizes the view first; the stage waits for its fonts and layout before it answers
        setShape(next.shape);
        setTimeout(() => show(next.side, next.shape), 60);
        return;
      }
      const { card, square } = shots.current;
      const key = done.current;
      if (key && card?.front && card.back && square?.front && square.back) await publishCard({ card, square } as Shots, message.tier, key);
      log("published");
      finish(true);
    } catch (error) {
      log("failed", error instanceof Error ? error.message : String(error));
      finish(false);
    }
  };

  if (!job) return null;
  return (
    <View ref={frame} collapsable={false} pointerEvents="none" style={[styles.frame, size]}>
      <WebView
        key={job.id}
        ref={web}
        source={{ uri: appUrl(CARD_STAGE_PATH) }}
        style={styles.web}
        injectedJavaScriptBeforeContentLoaded={bootScript}
        onMessage={(event) => void onMessage(event)}
        onError={() => finish(false)}
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        domStorageEnabled
        javaScriptEnabled
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        textZoom={100}
        setSupportMultipleWindows={false}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  // behind the app's own web view: drawn, so it can be photographed, but never seen
  frame: { position: "absolute", left: 0, top: 0, zIndex: -1, backgroundColor: "transparent" },
  web: { flex: 1, backgroundColor: "transparent" },
});
