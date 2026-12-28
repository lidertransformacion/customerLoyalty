/**
 * The one error shape of the Brújula API and every code it can carry.
 *
 * Types and literals only: compiled by the Expo root, by `web/` and by `api/`.
 *
 * Every non-2xx answer under `/api` is `{ "error": { code, message, fields? } }`.
 * `message` is English and meant for logs and developers; the app shows its own text,
 * looked up by `code` in `src/i18n/strings.ts` (customer) or `web/src/staff/i18n/es.ts` (staff).
 */

/** Each code with the HTTP status it always travels with. */
export const ERROR_STATUS = {
  /* 400: the request is malformed */
  bad_request: 400,
  /** One or more fields failed validation. `fields` says which and why. */
  validation_failed: 400,
  /** The counter QR is not one of ours (bad prefix, bad signature). */
  token_invalid: 400,
  /** The `memberRef` is not one of ours, or belongs to another cashier or store. */
  member_ref_invalid: 400,
  /** Wrong, used, expired or exhausted reset or setup code. One answer for all four. */
  reset_code_invalid: 400,
  /** 21-Dec: the sign-in code is wrong, used or expired, or the phone has no account. One answer for all of them. */
  login_code_invalid: 400,
  /** The presenceRef is not ours, or belongs to another cashier or store. */
  presence_invalid: 400,

  /* 401: who are you */
  /** No session, or it expired or was revoked. */
  unauthenticated: 401,
  /** Wrong cedula or password (or username or password). Same answer for an unknown account. */
  invalid_credentials: 401,

  /* 403: you may not */
  /** `details.reason` tells some cases apart (`ForbiddenReason`). */
  forbidden: 403,
  /** State-changing request without the right `Origin` or without the `X-LBT-CSRF` header. */
  csrf_failed: 403,
  /** The staff member does not work at that store. */
  store_scope: 403,
  /** The action needs a higher verification level. `details.requiredLevel`, `details.currentLevel`. */
  verification_required: 403,
  account_suspended: 403,
  /** The feature is switched off. `details.flag` names it. */
  feature_off: 403,
  /** A staff member cannot register a purchase for their own cedula. */
  self_accrual_blocked: 403,
  /** Sign-up needs an invite code and none was sent. */
  invite_required: 403,
  /** The invite code does not exist, is switched off, expired or used up. */
  invite_invalid: 403,
  /** Cashier: 15 minutes on their own entry. Lead: same business day in their store. */
  reversal_window_closed: 403,
  /** Redemptions rest for 24 hours after a counter password reset. `details.until`. */
  redemptions_frozen: 403,
  /** The staff member must set their own password before doing anything else. */
  password_change_required: 403,
  /** Purchases are registered only at a store marked `pilot` (`StoreView.pilot`). */
  store_not_pilot: 403,
  /**
   * A staff member cannot act on the member account that has their own cedula: redeem, hand over,
   * void, mark the cedula seen, issue its reset code, adjust it or change its status. Nor void,
   * from the panel, a redemption they handed over themselves (schema 3).
   */
  self_redemption_blocked: 403,
  /** A lead voids the same business day, at their store. Later it is the admin's, in the panel. */
  void_window_closed: 403,
  /**
   * Schema 10: the QR of the Wallet card (`BRJ1.`, static) was read with `purpose: "redeem"`. It only
   * identifies the member and lets a purchase earn; a reward needs the app's rotating QR (`LBT1.`).
   */
  card_code_not_for_redeem: 403,

  /* 404 */
  not_found: 404,
  /** No member behind that cedula (typed at the counter). */
  member_not_found: 404,

  /* 409: the state does not allow it */
  /** That cedula already has an account. Only reachable with a valid invite code. */
  cedula_taken: 409,
  /** 21-Dec: that phone already has an account. */
  phone_taken: 409,
  /** That receipt already earned cerezas in this country, or was reversed leaving a debt (then it never earns again). */
  receipt_already_registered: 409,
  /** The sign-up accepted an older policy version than the current one. */
  policy_outdated: 409,
  already_reversed: 409,
  /** The member already has a reward waiting at the counter. */
  redemption_already_active: 409,
  /** The redemption was already handed over, released or expired. */
  redemption_not_active: 409,
  /** `details.missing` cerezas short. */
  insufficient_cerezas: 409,
  /** Same `Idempotency-Key`, different request. */
  idempotency_key_reused: 409,
  username_taken: 409,
  invite_code_taken: 409,
  /** The staff session has not chosen a store yet (`PUT /staff/me/store`). */
  store_required: 409,
  conflict: 409,
  /** That code already paid for a redemption. One code, one reward. */
  presence_used: 409,
  /** The redemption was already voided. */
  already_voided: 409,
  /** Schema 11: the member is already at verification level 2; there is nothing to verify. */
  identity_already_verified: 409,
  /**
   * Schema 12: a once-per-member reward (`welcome`, the first premium coffee) was already delivered
   * to this member and not voided. Holding it, or redeeming it at the till, again is refused.
   */
  reward_already_claimed: 409,

  /* 410: it was valid once */
  /** The counter QR is older than two minutes. The app refreshes it. */
  token_expired: 410,
  /** More than ten minutes since the member was resolved. Scan again. */
  member_ref_expired: 410,
  /** More than three minutes since the QR was read for a redemption. Read it again. */
  presence_expired: 410,

  /* 413, 415 */
  payload_too_large: 413,
  unsupported_media_type: 415,

  /* 422: well formed, but a rule says no */
  /** `fields.password` is one of `too_short`, `too_long`, `common`, `contains_cedula`. */
  weak_password: 422,
  /** The required consent box is not ticked, or a required consent cannot be withdrawn here. */
  consent_required: 422,
  /** Below COP 1.000 or above COP 300.000. */
  amount_out_of_range: 422,
  /**
   * The receipt reference is not an Odoo order reference (`[Orden] NNNNN-NNN-NNNN`, segments of up
   * to 5, 3 and 4 digits, hyphens or spaces): `fields.receiptRef: "invalid"`. Or its digits are the
   * member's cedula: `fields.receiptRef: "cedula"`. Neither is stored nor audited.
   */
  receipt_format_invalid: 422,
  /** Beans above the total; or, with `fields.grainAmountCop: "unavailable"` and `details.flag: "grain_at_counter"`, any beans while that switch is off. */
  grain_exceeds_total: 422,
  /** The number typed by the lead does not match the account behind the `memberRef`. */
  cedula_mismatch: 422,
  /** The counter reset needs every check ticked. */
  checks_incomplete: 422,
  /** A reason is mandatory (adjustment, reversal with `other`, suspension). */
  reason_required: 422,
  /** The QR read belongs to another member than the one found before. */
  presence_mismatch: 422,

  /* 426 */
  /** The app on this phone is older than the API accepts. It reloads itself. */
  client_outdated: 426,

  /* 429: slow down. Always with `retryAfter` seconds and a `Retry-After` header. */
  rate_limited: 429,
  /** Three purchases per member per business day. */
  member_daily_limit: 429,
  /** Three counter resets per staff member per day (`RESETS_PER_STAFF_PER_DAY`), one per member per 24 hours (`RESET_MEMBER_COOLDOWN_HOURS`). `details.limit` says which (schema 3). */
  reset_limit: 429,
  /** One delivered redemption per member per business day (`MEMBER_DAILY_REDEMPTIONS`). A voided one still counts. */
  redemption_daily_limit: 429,
  /** Schema 11: `IDENTITY_ATTEMPTS_PER_DAY` identity checks started this Bogotá day (each costs money at the provider). `retryAfter` runs to midnight. */
  identity_attempts_exhausted: 429,

  /* 5xx */
  internal: 500,
  not_implemented: 501,
  /** The kill switch is on. Reads still work. */
  maintenance: 503,
  /** The database or the hashing queue cannot take the request right now. */
  unavailable: 503,
  /** 21-Dec: no sender of sign-in codes is configured (`LOGIN_CODE_PROVIDER`): the counter helps instead. */
  login_code_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export type ErrorStatus = (typeof ERROR_STATUS)[ErrorCode];

/** Why a password was refused, in `fields.password` of a `weak_password` answer. */
export type WeakPasswordReason = "too_short" | "too_long" | "common" | "contains_cedula";

/**
 * Why one field failed. Short machine words, never sentences:
 * `required`, `invalid`, `too_short`, `too_long`, `out_of_range`, `unknown`, or a `WeakPasswordReason`.
 */
export type FieldErrors = Record<string, string>;

/** Extra facts some codes carry so the app can say something useful. All optional. */
export type ErrorDetails = {
  /** `verification_required` */
  requiredLevel?: 0 | 1 | 2;
  currentLevel?: 0 | 1 | 2;
  /** `insufficient_cerezas` */
  missing?: number;
  /** `feature_off` */
  flag?: string;
  /** `redemptions_frozen`: ISO-8601 UTC instant. */
  until?: string;
  /** `client_outdated` */
  minClientVersion?: number;
  /**
   * Why a `403 forbidden` (or another refusal that needs telling apart) was given:
   *   `staff_cedula_required`  a cashier or lead without their own cedula on file, at any counter route
   *   `reversal_shortfall`     a cashier's reversal would take back cerezas already spent: a lead or the admin does it
   *   `own_cedula`             a staff member clearing or changing their own cedula on file
   *   `phone_is_door`          0016: removing the phone of an account that has no password; it can be replaced, not removed
   */
  reason?: ForbiddenReason;
  /** `reset_limit`: which allowance ran out. `retryAfter` says when it opens again. */
  limit?: ResetLimit;
  /** `forbidden` with `reason: "reversal_shortfall"`: the cerezas that would become the member's debt. */
  shortfall?: number;
  /**
   * Schema 4, `POST /me/orders`: which allowance said no.
   *   `open_orders`  `409 conflict`: the member already has `ORDER_MAX_OPEN_PER_MEMBER` orders waiting
   *   `hourly`       `429 rate_limited`: `ORDER_MAX_PER_MEMBER_PER_HOUR` orders sent in the last hour
   *   `store_day`    `429 rate_limited`: the store took `ORDER_MAX_PER_STORE_PER_DAY` orders today
   */
  orderLimit?: OrderLimit;
  /** Schema 4, `409 conflict` on a board action: the order's status now (`OrderStatus`), so the board can redraw. */
  orderStatus?: "received" | "delivered" | "cancelled";
  /**
   * Schema 6, `409 conflict` on `POST /me/feedback`:
   *   `already_answered`  the visit was rated or skipped already
   *   `not_delivered`     the order was not handed over
   *   `reversed`          the purchase was reversed
   *   `window_closed`     more than `FEEDBACK_WINDOW_HOURS` ago
   */
  feedback?: "already_answered" | "not_delivered" | "reversed" | "window_closed";
  /**
   * Schema 17, `409 conflict` on `POST /me/bookings`:
   *   `already_open`  the member already holds a table (`BOOKING_MAX_OPEN_PER_MEMBER`)
   */
  booking?: "already_open";
  /**
   * Schema 18, `409 conflict` on `POST /me/orders/:id/pay`:
   *   `not_card`   the order was sent to be paid at the till
   *   `paid`       the provider already approved it
   *   `closed`     the order was handed over or called off
   */
  payment?: "not_card" | "paid" | "closed";
};

/** `details.orderLimit` (schema 4). */
export type OrderLimit = "open_orders" | "hourly" | "store_day";

/** `details.reason` of a refusal that needs telling apart. Additive since schema 3. */
export type ForbiddenReason = "staff_cedula_required" | "reversal_shortfall" | "own_cedula" | "phone_is_door";

/**
 * `details.limit` of `429 reset_limit` (schema 3):
 *   `staff_daily`      this staff member issued `RESETS_PER_STAFF_PER_DAY` codes in 24 hours
 *   `member_cooldown`  this member used a code less than `RESET_MEMBER_COOLDOWN_HOURS` ago
 * In both cases an admin can still issue one from another account at the counter.
 */
export type ResetLimit = "staff_daily" | "member_cooldown";

export type ApiErrorBody = {
  error: {
    code: ErrorCode;
    /** English, for developers and logs. Never shown to a guest as is. */
    message: string;
    fields?: FieldErrors;
    details?: ErrorDetails;
    /** Seconds to wait. Present on every 429 and on some 503. */
    retryAfter?: number;
    /** The id of this request in the server logs (also in the `X-Request-Id` header). */
    requestId?: string;
  };
};

export function isErrorCode(value: string): value is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_STATUS, value);
}
