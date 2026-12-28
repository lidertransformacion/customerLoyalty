import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { loginWithCode, requestLoginCode } from "./code";
import { login, logout } from "./login";
import { consumePasswordReset } from "./reset";
import { codeLoginBody, codeRequestBody, loginBody, resetConsumeBody, signupBody } from "./schemas";
import { signup } from "./signup";

/**
 * Sign-up, sign-in, sign-out and the counter-issued password reset, for members.
 *
 * - `signup.ts`: one transaction: the invite code (checked and counted first, so `cedula_taken`
 *   is only reachable with a valid invite), the member, one `consents` row per accepted purpose
 *   with the policy version in force, the welcome ledger row (`WELCOME_BONUS`), the welcome
 *   stamps (no bonus), the session and the audit row.
 * - `login.ts`: `beginAttempt` (the atomic gate, BEFORE the hash), then `hasher.verify`, or
 *   `hasher.verifyDummy` for an unknown cedula so both take the same time and give the same
 *   answer, then `clearThrottle` only when the password was right. Never a hard lock-out.
 * - `reset.ts`: the gate, the hash of the new password, then `redeemPasswordReset`
 *   (`domain/resets.ts`, the other half of what the counter module issues) inside
 *   `withMemberLock`. A wrong guess commits its count and answers the uniform
 *   `reset_code_invalid`; a right one closes every session, sets `redemptions_frozen_until` and
 *   signs in.
 * - `code.ts` (21-Dec): the sign-in by phone for the accounts without a password: a six-digit
 *   code sent to the member's number (`src/login-codes`), hashed like a reset code, five tries,
 *   ten minutes; the right one signs in and marks the number verified.
 * - `session.ts`: opening the member session inside those transactions.
 */
export const authModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "auth");

  routes.handle("auth.signup", { body: signupBody }, signup); // POST /auth/signup
  routes.handle("auth.login", { body: loginBody }, login); // POST /auth/login
  routes.handle("auth.codeRequest", { body: codeRequestBody }, requestLoginCode); // POST /auth/code
  routes.handle("auth.codeLogin", { body: codeLoginBody }, loginWithCode); // POST /auth/code/login
  routes.handle("auth.logout", {}, logout); // POST /auth/logout
  routes.handle("auth.passwordResetConsume", { body: resetConsumeBody }, consumePasswordReset); // POST /auth/password-reset/consume
};

export default authModule;
