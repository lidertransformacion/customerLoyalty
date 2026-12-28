/**
 * Feature flags of the Brújula pilot: the switches the server sends to the app and to the staff pages.
 *
 * Types and literals only. This file is compiled by the Expo root, by `web/` and by `api/`,
 * so it imports nothing and touches no Node or DOM API.
 *
 * The values live in the `feature_flags` table (seeded by migration 0001 with `FLAG_DEFAULTS`)
 * and change through `PUT /api/v1/admin/flags/:key`. The server is the authority: the app hides
 * what is off, and the API answers `403 feature_off` if a hidden feature is called anyway.
 */

export const FLAG_KEYS = [
  /** New accounts can be created. Off: `POST /auth/signup` answers `feature_off`. */
  "signup_open",
  /** Sign-up needs a valid invite code. On for the whole closed pilot. */
  "invite_required",
  /** The counter can register purchases (cerezas and the place stamp). */
  "earn_counter",
  /** Members can hold a reward and the counter can hand it over. */
  "redeem",
  /** Usage events are stored for members who granted `personalisation`. */
  "events_capture",
  /** Kill switch: every state-changing request answers `503 maintenance`; reads keep working. */
  "maintenance",
  /** Courtesies decided by the server (first visit, birthday, repair). */
  "courtesies",
  /** Prepaid balance: the wallet screen and its top-ups. */
  "wallet",
  /** Online payments (PSE, cards) through a provider. */
  "payments",
  /** The member's card in Apple Wallet and Google Wallet (schema 10). */
  "wallet_passes",
  /** Ordering from the table or for pickup. */
  "table_order",
  /** Identity verification with a provider (verification level 2). */
  "identity_verification",
  /** Bringing a Leal balance over. */
  "leal_migration",
  /** In-app messages created in the admin panel (home card or sheet). */
  "campaigns",
  /**
   * Reserved: Home ordered by what the member does (usage events). Capture is governed by
   * `events_capture` and consent, not by this. The picks from the taste answers follow `taste_questions`.
   */
  "personalisation",
  /**
   * «Déjanos conocerte» (schema 5): the quiz, its entry points, and the picks of Home and the
   * «Para ti» marks of the menu ranked from its answers. Off: nothing is asked and Home keeps the
   * house picks; erasing the answers (an empty PUT, or withdrawing `personalisation`) needs it on
   * for the PUT, while the withdrawal always works.
   */
  "taste_questions",
  /**
   * Rating and comment after a visit. Schema 6: «¿Cómo estuvo?» after a delivered order or a
   * registered purchase (`POST /me/feedback`, `GET /me/feedback/due`). Off: nothing is asked.
   */
  "feedback",
  /** Name and email search at the counter. Off: QR and typed cedula still work. */
  "counter_search",
  /** A cashier can start a redemption after reading the member's live QR. */
  "counter_redeem",
  /** The optional profile details (gender, birth year) are asked and stored. On: the member decides (owner, 30-Nov-2026). */
  "profile_details",
  /**
   * The counter may declare part of a ticket as whole-bean bags (`grainAmountCop`, double
   * cerezas). Off (the default, 30-Nov review S7): a non-zero `grainAmountCop` is
   * `422 grain_exceeds_total` with `fields.grainAmountCop: "unavailable"`. The owner decides.
   */
  "grain_at_counter",
  /**
   * Schema 6: Home's picks may come from a stored AI profile (Claude, server side) when it is
   * fresh, before the rules engine. Only for members who granted `personalisation`; off, or with
   * no fresh profile, or with the month's AI budget spent, Home keeps the rules' picks.
   */
  "ai_recommendations",
  /**
   * Schema 6: every new «¿Cómo estuvo?» comment is scrubbed of personal data and read by Claude
   * (sentiment, topics, urgency). Off: ratings and comments are still stored, and a 1–2 star
   * rating still raises an alert by rule; nothing is sent to the model.
   */
  "ai_sentiment",
  /**
   * Schema 15: push notifications to the native app (iOS and Android). On: the page registers the
   * phone's Expo push token (`PUT /me/push-devices`) and the server tells the member when their
   * order is handed over at the bar and when a purchase at the counter credits cerezas. Off: the
   * two device routes answer `403 feature_off` and nothing is sent. Sending also needs a provider
   * on the server (`PUSH_PROVIDER`).
   */
  "push_notifications",
  /**
   * Schema 17: «Reservas», a table held from the app (`POST /me/bookings`). Off: the routes answer
   * `403 feature_off` and the app says bookings are on their way.
   */
  "bookings",
] as const;

export type FlagKey = (typeof FLAG_KEYS)[number];

export type Flags = Record<FlagKey, boolean>;

/**
 * What is on and off on Monday 30 November 2026. Migration 0001 seeds the first sixteen; 0002
 * seeds the three switches of the counter redemption and the profile details; 0003 seeds
 * `grain_at_counter` (off); 0006 seeds `ai_recommendations` and `ai_sentiment` (off); 0010 seeds
 * `wallet_passes` (off); 0015 seeds `push_notifications` (on); 0017 seeds `bookings` (on).
 */
export const FLAG_DEFAULTS: Flags = {
  signup_open: true,
  invite_required: true,
  earn_counter: true,
  redeem: true,
  events_capture: true,
  maintenance: false,
  courtesies: false,
  wallet: false,
  payments: false,
  wallet_passes: false,
  table_order: false,
  identity_verification: false,
  leal_migration: false,
  campaigns: false,
  personalisation: false,
  taste_questions: false,
  feedback: false,
  counter_search: true,
  counter_redeem: true,
  profile_details: true,
  grain_at_counter: false,
  ai_recommendations: false,
  ai_sentiment: false,
  push_notifications: true,
  bookings: true,
};

export function isFlagKey(value: string): value is FlagKey {
  return (FLAG_KEYS as readonly string[]).includes(value);
}
