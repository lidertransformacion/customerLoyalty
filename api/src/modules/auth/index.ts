import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { loginWithCode, requestLoginCode } from "./code";
import { logout } from "./logout";
import { codeLoginBody, codeRequestBody, signupBody } from "./schemas";
import { signup } from "./signup";

/**
 * The door of a member (29-Dec, Twilio Verify): a code to the mobile, and nothing else.
 *
 * - `code.ts`: `POST /auth/code` sends the six digits (the human check, the house's list of
 *   countries and its counts first; `src/otp`); `POST /auth/code/login` has the sender judge
 *   them and, when approved, signs this phone in or hands back the proof a sign-up needs.
 * - `signup.ts`: one transaction: the proof (spent for the new member), the invite code (checked
 *   and counted first, so `phone_taken` is only reachable with a valid invite), the member with
 *   the phone as its verified contact, one `consents` row per accepted purpose with the policy
 *   version in force, the welcome ledger row (`WELCOME_BONUS`), the welcome stamps (no bonus),
 *   the session and the audit row. No cedula, no password.
 * - `logout.ts`: closing the member session.
 * - `session.ts`: opening the member session inside those transactions.
 *
 * Gone since 29-Dec, on purpose: `POST /auth/login` (cedula and password) and
 * `POST /auth/password-reset/consume` (the counter's reset code). Neither opens a member session
 * any more; the staff sign-in (`staff.login`) is its own door and unchanged.
 */
export const authModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "auth");

  routes.handle("auth.signup", { body: signupBody }, signup); // POST /auth/signup
  routes.handle("auth.codeRequest", { body: codeRequestBody }, requestLoginCode); // POST /auth/code
  routes.handle("auth.codeLogin", { body: codeLoginBody }, loginWithCode); // POST /auth/code/login
  routes.handle("auth.logout", {}, logout); // POST /auth/logout
};

export default authModule;
