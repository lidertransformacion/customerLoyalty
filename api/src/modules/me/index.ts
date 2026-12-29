import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { zPageQuery } from "../../lib/validate";
import { addContact, removeContact, requestEmailCode, requestPhoneCode } from "./contacts";
import { counterToken, home, ledger } from "./home";
import { reauthenticate, requestReauthCode } from "./reauth";
import { exportMe, getMe, setConsent, setProfileDetails, setTasteAnswers, updateMe } from "./profile";
import { cancelRedemption, createRedemption } from "./redemptions";
import { usuals } from "./usuals";
import {
  addContactBody,
  consentParams,
  createRedemptionBody,
  homeQuery,
  idParams,
  emailCodeRequestBody,
  phoneCodeRequestBody,
  reauthBody,
  reauthCodeRequestBody,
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
 * - `contacts.ts`: a phone (29-Dec) or an email (29-Dec, the second door) only with the code sent to it
 *   (`POST /me/contacts/phone/code` first), stored verified. Masked in every view. Changing the
 *   phone needs a fresh session (`reauth.ts`): signed in, or re-confirmed with a code to the
 *   CURRENT number, within `PHONE_CHANGE_FRESH_MINUTES`; otherwise `403 reauth_required`.
 * - `reauth.ts`: `POST /me/reauth/code` sends a code to the number on file, `POST /me/reauth`
 *   checks it and stamps the session. No password route is left: staff keep theirs.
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
  routes.handle("me.reauthCodeRequest", { body: reauthCodeRequestBody }, requestReauthCode); // POST /me/reauth/code
  routes.handle("me.reauth", { body: reauthBody }, reauthenticate); // POST /me/reauth
  routes.handle("me.phoneCodeRequest", { body: phoneCodeRequestBody }, requestPhoneCode); // POST /me/contacts/phone/code
  routes.handle("me.emailCodeRequest", { body: emailCodeRequestBody }, requestEmailCode); // POST /me/contacts/email/code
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
