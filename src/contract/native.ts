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

export type NativeFeature = "push" | "apple-wallet" | "location";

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
  | { type: "open-external"; url: string };

export type FromNative =
  | { type: "push-token"; token: string; platform: NativePlatform; appVersion: string }
  | { type: "push-permission"; permission: PushPermission }
  /** A notification was tapped: open this path of the app (always a path, never a full URL). */
  | { type: "navigate"; path: string }
  /** The app came back to the front or the connection returned: read the server again. */
  | { type: "resume" }
  | { type: "apple-wallet-result"; added: boolean; error?: string };
