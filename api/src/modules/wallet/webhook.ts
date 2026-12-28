import type { Handler } from "../../http/route";
import { apiError } from "../../lib/errors";
import { findOrderPayment, settleOrderPayment } from "../orders/payments";
import { logPaymentEvent, settleTopup } from "./settle";

/**
 * `POST /api/v1/payments/webhook/:provider`: the provider's notice. No session and no CSRF check
 * (`app.ts` exempts this route): what proves it is the provider's signature over the raw body
 * (`request.rawBody`). Answers:
 *   404  the provider in the URL is not the one this server runs
 *   401  the signature does not check; a `payment_events` row with `signature_ok = false` and nothing else
 *   200  `{ received: true }` for every notice whose signature checks, also one about a top-up we do
 *        not know or an event we do not act on, so the provider stops retrying. A repeated APPROVED
 *        finds the top-up approved and credits nothing.
 * Schema 18: a notice about an order paid from the phone (its reference starts with `P-`, a top-up's
 * with `R-`; or the provider's id names an order payment) settles that payment instead
 * (`../orders/payments.ts`). The top-up path is unchanged.
 */
export const webhook: Handler<"wallet.webhook"> = async ({ params, ctx, now, request }) => {
  const provider = ctx.payments;
  if (!provider || provider.name !== params.provider) throw apiError("not_found");

  const raw = request.rawBody ?? "";
  const notice = provider.verifyWebhook(request.headers, raw);
  if (!notice) {
    await logPaymentEvent(ctx, { topupId: null, provider: provider.name, providerRef: null, source: "webhook", status: null, signatureOk: false, raw: { bytes: Buffer.byteLength(raw) }, now });
    request.log.warn({ provider: provider.name }, "payment notice with a bad signature");
    throw apiError("unauthenticated", { message: "The notice's signature does not check." });
  }

  const byRef = notice.providerRef
    ? await ctx.db.selectFrom("topups").select("id").where("provider", "=", provider.name).where("provider_ref", "=", notice.providerRef).executeTakeFirst()
    : undefined;
  const byReference =
    !byRef && notice.reference && !notice.reference.startsWith("P-")
      ? await ctx.db.selectFrom("topups").select("id").where("provider", "=", provider.name).where("reference", "=", notice.reference).executeTakeFirst()
      : undefined;
  const topup = byRef ?? byReference;
  const orderPayment = topup ? undefined : await findOrderPayment(ctx.db, provider.name, notice);

  if ((!topup && !orderPayment) || notice.status === null) {
    await logPaymentEvent(ctx, { topupId: topup?.id ?? null, orderPaymentId: orderPayment?.id ?? null, provider: provider.name, providerRef: notice.providerRef, source: "webhook", status: notice.status, signatureOk: true, raw: notice.raw, now });
    return { received: true };
  }

  if (orderPayment) {
    await settleOrderPayment(
      ctx,
      orderPayment.id,
      { status: notice.status, providerRef: notice.providerRef, ...(notice.amountCop !== undefined ? { amountCop: notice.amountCop } : {}), raw: notice.raw },
      { source: "webhook", signatureOk: true, actor: { type: "system" }, now },
    );
    return { received: true };
  }
  if (!topup) throw new Error("unreachable: a notice is about a top-up or an order payment");

  await settleTopup(
    ctx,
    topup.id,
    { status: notice.status, providerRef: notice.providerRef, ...(notice.amountCop !== undefined ? { amountCop: notice.amountCop } : {}), raw: notice.raw },
    { source: "webhook", signatureOk: true, actor: { type: "system" }, now },
  );
  return { received: true };
};
