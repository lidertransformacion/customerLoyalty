import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { zPageQuery } from "../../lib/validate";
import { addContact, removeContact } from "./contacts";
import { counterToken, home, ledger } from "./home";
import { changePassword } from "./password";
import { exportMe, getMe, setConsent, setProfileDetails, setTasteAnswers, updateMe } from "./profile";
import { cancelRedemption, createRedemption } from "./redemptions";
import { usuals } from "./usuals";
import {
  addContactBody,
  changePasswordBody,
  consentParams,
  createRedemptionBody,
  homeQuery,
  idParams,
  profileDetailsBody,
  setConsentBody,
  tasteAnswersBody,
  updateMeBody,
} from "./schemas";

/**
 * The signed-in member: profile, consents, contacts, the counter QR, Home, redemptions, taste answers, export.
 *
 * - Balance, stamps and level always come from the server (`buildMemberView`, `rewardViews` in
 *   `domain/views.ts`); nothing the browser sends is a balance. `view.ts` is the one way a
 *   handler here answers with the member.
 * - `profile.ts`: `GET`/`PATCH /me`, the optional consents (a change is a new row, never an
 *   update), the optional details (gender, birth year; `demographics` in the same book), the
 *   taste answers and the export.
 * - `password.ts`: `POST /me/password`, in the per-IP auth bucket (`AUTH_LIMITED` in
 *   `http/route.ts`) and behind `beginAttempt` like a sign-in.
 * - `contacts.ts`: a phone or an email, stored unverified, masked in every view.
 * - `home.ts`: `GET /me/home` (settles a stale hold first, then asks `selectCampaignForMember`
 *   of the campaigns module for the one message to show), the ledger pages and the counter QR.
 * - `usuals.ts`: `GET /me/usuals`, «¿Lo de siempre?»: what the member orders and looks at most.
 * - `redemptions.ts`: `holdRedemption` and `releaseRedemption` (`domain/redemptions.ts`) inside
 *   `withMemberLock`.
 */
export const meModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "me");

  routes.handle("me.get", {}, getMe); // GET /me
  routes.handle("me.update", { body: updateMeBody }, updateMe); // PATCH /me
  routes.handle("me.setConsent", { params: consentParams, body: setConsentBody }, setConsent); // PUT /me/consents/:purpose
  routes.handle("me.changePassword", { body: changePasswordBody }, changePassword); // POST /me/password
  routes.handle("me.addContact", { body: addContactBody }, addContact); // POST /me/contacts
  routes.handle("me.removeContact", { params: idParams }, removeContact); // DELETE /me/contacts/:id
  routes.handle("me.counterToken", {}, counterToken); // GET /me/counter-token
  routes.handle("me.home", { query: homeQuery }, home); // GET /me/home
  routes.handle("me.ledger", { query: zPageQuery }, ledger); // GET /me/ledger
  routes.handle("me.createRedemption", { body: createRedemptionBody }, createRedemption); // POST /me/redemptions
  routes.handle("me.cancelRedemption", { params: idParams }, cancelRedemption); // DELETE /me/redemptions/:id
  routes.handle("me.setTasteAnswers", { body: tasteAnswersBody }, setTasteAnswers); // PUT /me/taste-answers
  routes.handle("me.export", {}, exportMe); // GET /me/export
  routes.handle("me.setProfileDetails", { body: profileDetailsBody }, setProfileDetails); // PUT /me/profile-details
  routes.handle("me.usuals", {}, usuals); // GET /me/usuals
};

export default meModule;
