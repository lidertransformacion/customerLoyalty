import { APP_ORIGIN } from "./config";

/**
 * What a link does inside the shell. The app's own pages, and the pages a flow needs to come back
 * from (the payment gateway, identity verification), stay in the web view. Links meant for another
 * app (Google Wallet, maps, WhatsApp, the phone, mail) leave it.
 */
const OUTSIDE_HOSTS = [
  "pay.google.com",
  "wallet.google.com",
  "maps.google.com",
  "maps.app.goo.gl",
  "goo.gl",
  "maps.apple.com",
  "wa.me",
  "api.whatsapp.com",
  "instagram.com",
  "www.instagram.com",
  "facebook.com",
  "www.facebook.com",
  "apps.apple.com",
  "play.google.com",
];

export type LinkDecision = "inside" | "outside";

export function decide(url: string): LinkDecision {
  if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:")) return "inside";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "outside";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "outside"; // tel:, mailto:, whatsapp:, intent:
  if (parsed.origin === APP_ORIGIN) return "inside";
  const host = parsed.hostname.toLowerCase();
  if (OUTSIDE_HOSTS.includes(host)) return "outside";
  if (host === "www.google.com" && parsed.pathname.startsWith("/maps")) return "outside";
  return "inside";
}
