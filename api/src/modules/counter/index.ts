import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { issueResetCode, markIdSeen, resolveMember, verifyIdentityInPerson } from "./members";
import { registerPurchase, reverseCounterPurchase, today } from "./purchases";
import { redeemAtTill, voidAtTill } from "./redeem";
import { consumeHeldRedemption } from "./redemptions";
import {
  consumeRedemptionBody,
  idParam,
  idSeenBody,
  identityInPersonBody,
  passwordResetBody,
  redeemBody,
  registerPurchaseBody,
  resolveBody,
  reversePurchaseBody,
  searchBody,
  todayQuery,
  voidRedemptionBody,
} from "./schemas";
import { searchMembers } from "./search";

/**
 * The counter page (/barra): resolve a member (QR, typed cedula, or a QR expected after a name or
 * email search), register a receipt, reverse, hand over a reward held in the app, start and deliver
 * a reward with a QR read for it (`redeem.ts`), void a delivered one (lead or admin), mark the
 * cedula as seen, verify the identity in person (level 2, schema 11), issue a reset code, and the
 * list of today.
 *
 * The door (`http/route.ts`) has already checked the session, the role, the store the session
 * works at, the feature flag, maintenance, the Idempotency-Key and the body. What the handlers
 * add, all of them the same way:
 *
 * - There is no member id on the wire. A member is found by the rotating QR or the typed cedula
 *   (`members.ts`), and every later action sends back the signed `memberRef`, which
 *   `ctx.tokens.verifyMemberRef` accepts only from the staff member and the store it was issued to.
 * - Nothing is written about a member outside `withMemberLock`, and the audit row of what a
 *   person did goes in that same transaction.
 * - The rules are the shared ones: `assertPurchaseAllowed`, `postPurchase`, `reversePurchase`
 *   (`domain/purchases.ts`), `consumeRedemption` (`domain/redemptions.ts`), `issuePasswordReset`
 *   (`domain/resets.ts`), `redeemAtCounter`, `voidWindow`, `voidRedemption`. This module decides
 *   nothing about cerezas, stamps or levels.
 * - Typing finds, only the QR spends: a search hit (`search.ts`) yields a `candidateRef` that is
 *   accepted only as `expect` of a QR resolve; only a QR resolve with `purpose: "redeem"` yields
 *   the `presenceRef` that `POST /counter/redemptions` spends.
 */
export const counterModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "counter");

  routes.handle("counter.resolve", { body: resolveBody }, resolveMember); // POST /counter/members/resolve
  routes.handle("counter.idSeen", { body: idSeenBody }, markIdSeen); // POST /counter/members/id-seen
  routes.handle("counter.identityInPerson", { body: identityInPersonBody }, verifyIdentityInPerson); // POST /counter/members/identity-in-person
  routes.handle("counter.registerPurchase", { body: registerPurchaseBody }, registerPurchase); // POST /counter/purchases
  routes.handle("counter.reversePurchase", { params: idParam, body: reversePurchaseBody }, reverseCounterPurchase); // POST /counter/purchases/:id/reverse
  routes.handle("counter.consumeRedemption", { body: consumeRedemptionBody }, consumeHeldRedemption); // POST /counter/redemptions/consume
  routes.handle("counter.passwordReset", { body: passwordResetBody }, issueResetCode); // POST /counter/password-resets
  routes.handle("counter.today", { query: todayQuery }, today); // GET /counter/today
  routes.handle("counter.search", { body: searchBody }, searchMembers); // POST /counter/members/search
  routes.handle("counter.redeem", { body: redeemBody }, redeemAtTill); // POST /counter/redemptions
  routes.handle("counter.voidRedemption", { params: idParam, body: voidRedemptionBody }, voidAtTill); // POST /counter/redemptions/:id/void
};

export default counterModule;
