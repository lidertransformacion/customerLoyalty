import type { Handler } from "../../http/route";
import { ApiError, apiError } from "../../lib/errors";
import { logIdentityEvent, settleIdentity } from "./settle";

/**
 * `POST /api/v1/identity/webhook/:provider`: the provider's notice. No session and no CSRF check
 * (`app.ts` exempts this route): what proves it is the provider's signature over the raw body
 * (`request.rawBody`) and its timestamp. Answers:
 *   404  the provider in the URL is not the one this server runs
 *   401  the signature or the timestamp does not check; an `identity_events` row with
 *        `signature_ok = false` and nothing else
 *   503  the notice checked but the provider's API did not answer when asked for the decision: the
 *        provider retries, and the member's poll asks too
 *   200  `{ received: true }` for every notice whose signature checks, also one about a session we
 *        do not know or an event we do not act on, so the provider stops retrying.
 *
 * The notice's body is never taken as the decision: it only says "look again", and the decision is
 * read back from the provider's API with our key. A replayed notice finds the session decided and
 * changes nothing.
 */
export const webhook: Handler<"identity.webhook"> = async ({ params, ctx, now, request }) => {
  const provider = ctx.identity;
  if (!provider || provider.name !== params.provider) throw apiError("not_found");

  const raw = request.rawBody ?? "";
  const notice = provider.verifyWebhook(request.headers, raw, now);
  if (!notice) {
    await logIdentityEvent(ctx.db, { sessionId: null, provider: provider.name, providerSessionId: null, source: "webhook", status: null, signatureOk: false, payload: { bytes: Buffer.byteLength(raw) }, now });
    request.log.warn({ provider: provider.name }, "identity notice with a bad signature");
    throw apiError("unauthenticated", { message: "The notice's signature does not check." });
  }

  const byProviderId = notice.providerSessionId
    ? await ctx.db.selectFrom("identity_sessions").select(["id", "provider_session_id"]).where("provider", "=", provider.name).where("provider_session_id", "=", notice.providerSessionId).executeTakeFirst()
    : undefined;
  // a notice that beat our own record of the hand-over names the session by our id (`vendor_data`)
  const byOurId =
    !byProviderId && notice.sessionId
      ? await ctx.db.selectFrom("identity_sessions").select(["id", "provider_session_id"]).where("provider", "=", provider.name).where("id", "=", notice.sessionId).executeTakeFirst()
      : undefined;
  const session = byProviderId ?? byOurId;
  const providerSessionId = session?.provider_session_id ?? notice.providerSessionId;

  if (!session || notice.status === null || !providerSessionId) {
    await logIdentityEvent(ctx.db, { sessionId: session?.id ?? null, provider: provider.name, providerSessionId: notice.providerSessionId, source: "webhook", status: notice.status, signatureOk: true, payload: { notice: notice.summary }, now });
    return { received: true };
  }

  let decision;
  try {
    decision = await provider.fetchDecision(providerSessionId);
  } catch (error) {
    await logIdentityEvent(ctx.db, { sessionId: session.id, provider: provider.name, providerSessionId, source: "webhook", status: notice.status, signatureOk: true, payload: { notice: notice.summary, stage: "decision_unavailable" }, now });
    request.log.warn({ identitySessionId: session.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "identity provider unreachable for a notice");
    throw apiError("unavailable", { message: "The provider's decision could not be read; try again.", retryAfter: 30 });
  }

  try {
    await settleIdentity(ctx, session.id, decision, { source: "webhook", signatureOk: true, actor: { type: "system" }, now, providerSessionId, notice: notice.summary });
  } catch (error) {
    // a member deleted since: nothing to verify, and a 404 would only make the provider retry
    if (error instanceof ApiError && error.code === "member_not_found") return { received: true };
    throw error;
  }
  return { received: true };
};
