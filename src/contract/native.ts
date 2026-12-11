/**
 * The bridge between the Brújula app for iPhone and Android (`mobile/`, an Expo shell around the web
 * app) and the web app it shows (`web/`). Types only: both sides import them.
 *
 * Before the page loads, the shell sets `window.__BRUJULA_NATIVE__` (`NativeInfo`). Without it the
 * page is in a browser and none of this applies.
 *
 * Page → shell: `window.ReactNativeWebView.postMessage(JSON.stringify(message))` with a `ToNative`.
 * Shell → page: a `CustomEvent` named `NATIVE_EVENT` on `window`, its `detail` a `FromNative`.
 *
 * The shell never talks to the API: the page registers the push token with its own session
 * (`push.register`), so the cookie, the CSRF header and the rules stay where they are.
 */

export const NATIVE_EVENT = "brujula-native";

export type NativePlatform = "ios" | "android";

export type NativeInfo = {
  platform: NativePlatform;
  /** The shell's version, e.g. "1.0.0 (3)". */
  appVersion: string;
  /** What this shell can do; a page written for a newer shell checks before it asks. */
  features: readonly NativeFeature[];
};

export type NativeFeature = "push" | "apple-wallet" | "location" | "card-widget" | "card-widget-pin";

/** A side of the member's card. */
export type CardSide = "front" | "back";

/**
 * The two drawings of the card: `card`, the whole card (the medium and large widgets), and `square`,
 * the same material, logo, name and seals laid out in a square (the small widget).
 */
export type CardShape = "card" | "square";

/**
 * The page that draws the card for the phone's widget (`CARD_STAGE_PATH`): the shell loads it in a
 * hidden web view sized to the card, waits for `card-stage-ready`, and photographs the view. The
 * card in the widget is the web's own card, pixel for pixel.
 */
export const CARD_STAGE_PATH = "/tarjeta/foto";

/** Where a part of the card is, as fractions (0 to 1) of the card's width and height. */
export type CardBox = { x: number; y: number; width: number; height: number };

/** Whether the member allowed notifications on this phone. */
export type PushPermission = "granted" | "denied" | "undetermined";

export type ToNative =
  /** The member asked for notifications (a tap, in context): the shell may show the system prompt. */
  | { type: "push-enable" }
  /** Signed in: hand over the token if notifications are already allowed. Never prompts. */
  | { type: "push-sync" }
  /** A signed `.pkpass` (base64) the page fetched with the member's cookie: the shell shows «Add to Apple Wallet». */
  | { type: "apple-wallet"; pass: string }
  /** A link that leaves the app (Google Wallet, maps, WhatsApp, a payment page). */
  | { type: "open-external"; url: string }
  /**
   * What the card shows changed (or the member signed in): the shell photographs it again for the
   * widget. `key` is a summary that changes when the card does; null means no one is signed in, and
   * the widget goes back to its invitation.
   */
  | { type: "card-changed"; key: string | null }
  /**
   * The card stage drew `side`, fonts and images loaded: the shell may photograph it. `qr` (back) and
   * `flip` (the ↺ of the back) are where the widget's two tappable parts go.
   */
  | { type: "card-stage-ready"; side: CardSide; shape: CardShape; tier: string; qr: CardBox | null; flip: CardBox | null }
  /** The card stage cannot draw (signed out, or the account would not load). */
  | { type: "card-stage-empty" }
  /** «Ponla en tu pantalla»: the system's dialog that puts the card widget on the home screen (Android). */
  | { type: "card-widget-pin" };

export type FromNative =
  | { type: "push-token"; token: string; platform: NativePlatform; appVersion: string }
  | { type: "push-permission"; permission: PushPermission }
  /** A notification was tapped: open this path of the app (always a path, never a full URL). */
  | { type: "navigate"; path: string }
  /** The app came back to the front or the connection returned: read the server again. */
  | { type: "resume" }
  | { type: "apple-wallet-result"; added: boolean; error?: string }
  /** To the card stage: draw this side. */
  | { type: "card-side"; side: CardSide; shape?: CardShape };
