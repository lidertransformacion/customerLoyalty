import type { MemberOrderView, OrderPayNext } from "@/src/contract/api";
import { ORDER_PAYMENT_PENDING_EXPIRY_MINUTES, TOPUP_POLL_MIN_SECONDS } from "@/src/data/rules";

import { withSavepoint, withTransaction, type Queryable } from "../../db/tx";
import type { OrderPaymentRow, OrderRow, PaymentEventSource } from "../../db/types";
import { requestOrigin } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { audit, type AuditActor } from "../../lib/audit";
import { apiError, pgCode } from "../../lib/errors";
import { addMinutes } from "../../lib/time";
import { isSandboxProvider } from "../../payments/sandbox";
import type { CheckoutStart, WebhookNotice } from "../../payments/types";
import { isOpen, logPaymentEvent, type ProviderWord, type WarnLog } from "../wallet/settle";
import { newReference } from "../wallet/topups";
import { linesOf, toMemberOrderView } from "./views";

/**
 * An order paid from the phone with a card (schema 18, `migrations/0018_order_payments.sql`).
 *
 * The member sent the order with `payment: "card"`; it is at the bar already, with its payment
 * `pending`. `POST /me/orders/:id/pay` starts one attempt at the provider the wallet uses (the
 * same seam, `src/payments`; the card is typed on the provider's page, never here) and sends the
 * member there. Then, exactly as a top-up (`../wallet/settle.ts`), every path that learns the
 * payment's fate goes through `settleOrderPayment`: the provider's webhook, a poll from
 * `GET /me/orders/:id/payment`, the sandbox decision in development, and the server's own expiry
 * after `ORDER_PAYMENT_PENDING_EXPIRY_MINUTES`. It logs what was heard in `payment_events`, moves
 * the payment's status forward only, and writes the order's `payment_status`:
 *
 *   approved                  → `paid`: the bar hands the order over without charging
 *   declined, expired, error  → `failed` (unless another attempt already paid it): the till charges
 *                               as always, or the member tries the card again (a new payment)
 *
 * Decisions: ONE PAYMENT IN FLIGHT per order (the database holds the rule, `order_payments_one_open`);
 * paying again while it is pending answers the same page; after a failure a new attempt is made.
 * No money is moved here: the provider charges the card, this server only records its word. No
 * cerezas, no wallet.
 */

function memberActor(id: string): AuditActor {
  return { type: "member", id };
}

function noProvider(): never {
  throw apiError("feature_off", { message: "No payment provider is configured on this server.", details: { flag: "payments" } });
}

/** Where the provider sends the member back: the app's page of that order's payment. */
export function orderReturnUrl(ctx: AppContext, orderId: string): string {
  return `${ctx.env.publicOrigin}/pedidos/${orderId}/pago`;
}

/** The app page the sandbox sends the member to for an order payment (the web builds it). */
export function orderSandboxPagePath(orderId: string, paymentId: string): string {
  return `/pedidos/${encodeURIComponent(orderId)}/pago/sandbox?payment=${encodeURIComponent(paymentId)}`;
}

/* ---------- reading ---------- */

/** The member's own order; another member's does not exist for this one. */
async function ownOrder(db: Queryable, memberId: string, id: string): Promise<OrderRow> {
  const order = await db.selectFrom("orders").selectAll().where("id", "=", id).where("member_id", "=", memberId).executeTakeFirst();
  if (!order) throw apiError("not_found");
  return order;
}

/** The order's payment in flight (`created` or `pending`), if any. */
export async function openPaymentOf(db: Queryable, orderId: string): Promise<OrderPaymentRow | null> {
  return (await db.selectFrom("order_payments").selectAll().where("order_id", "=", orderId).where("status", "in", ["created", "pending"]).orderBy("created_at", "desc").executeTakeFirst()) ?? null;
}

async function viewOf(db: Queryable, order: OrderRow): Promise<MemberOrderView> {
  const [lines, store] = await Promise.all([linesOf(db, [order.id]), db.selectFrom("stores").select("name").where("id", "=", order.store_id).executeTakeFirst()]);
  return toMemberOrderView(order, lines.get(order.id) ?? [], store?.name ?? order.store_id);
}

function nextOf(row: OrderPaymentRow): OrderPayNext {
  return row.status === "pending" && row.redirect_url ? { kind: "redirect", url: row.redirect_url } : { kind: "none" };
}

/** `409 conflict` with `details.payment` unless the order can take a card payment now. */
function refuseUnlessPayable(order: OrderRow): void {
  if (order.payment !== "card") throw apiError("conflict", { message: "The order is paid at the till.", details: { payment: "not_card" } });
  if (order.payment_status === "paid") throw apiError("conflict", { message: "The order is already paid.", details: { payment: "paid" } });
  if (order.status !== "received") throw apiError("conflict", { message: "The order is closed.", details: { payment: "closed" } });
}

/* ---------- where the provider's word becomes the order's payment status ---------- */

export async function settleOrderPayment(
  ctx: AppContext,
  paymentId: string,
  word: ProviderWord,
  options: { source: PaymentEventSource; signatureOk?: boolean | null; actor: AuditActor; now: Date },
): Promise<OrderPaymentRow> {
  const head = await ctx.db.selectFrom("order_payments").select("order_id").where("id", "=", paymentId).executeTakeFirstOrThrow();
  return withTransaction(ctx.db, async (trx) => {
    // the order first, then the payment: the same order `payOrder` takes, so the two never wait on each other
    const order = await trx.selectFrom("orders").selectAll().where("id", "=", head.order_id).forUpdate().executeTakeFirstOrThrow();
    const payment = await trx.selectFrom("order_payments").selectAll().where("id", "=", paymentId).forUpdate().executeTakeFirstOrThrow();
    const { now } = options;
    const learnedRef = !payment.provider_ref && word.providerRef ? word.providerRef.slice(0, 128) : null;

    await logPaymentEvent(
      ctx,
      {
        topupId: null,
        orderPaymentId: paymentId,
        provider: payment.provider,
        providerRef: word.providerRef ?? payment.provider_ref,
        source: options.source,
        status: word.status,
        signatureOk: options.signatureOk ?? null,
        raw: word.raw,
        now,
      },
      trx,
    );

    const update = (values: Partial<Pick<OrderPaymentRow, "status" | "settled_at" | "provider_ref">>) =>
      trx
        .updateTable("order_payments")
        .set({ ...values, ...(learnedRef && values.provider_ref === undefined ? { provider_ref: learnedRef } : {}) })
        .where("id", "=", paymentId)
        .returningAll()
        .executeTakeFirstOrThrow();

    const settled = async (row: OrderPaymentRow, paid: boolean, details: Record<string, unknown>) => {
      // approved pays the order whatever came before (a late APPROVED means the money moved);
      // a failure marks it failed only while no attempt has paid it
      if (paid) await trx.updateTable("orders").set({ payment_status: "paid" }).where("id", "=", order.id).execute();
      else if (order.payment_status !== "paid") await trx.updateTable("orders").set({ payment_status: "failed" }).where("id", "=", order.id).execute();
      await audit(trx, {
        action: "orders.payment_settled",
        actor: options.actor,
        target: { type: "order_payment", id: row.id },
        storeId: order.store_id,
        at: now,
        details: { orderId: order.id, orderCode: order.code, memberId: order.member_id, reference: row.reference, amountCop: row.amount_cop, status: row.status, paid, via: options.source, ...details },
      });
      return row;
    };

    // still on its way: only remember the provider's id if this is the first time we hear it
    if (word.status === "pending") {
      if (payment.status === "created" && payment.redirect_url) return update({ status: "pending" });
      return learnedRef ? update({}) : payment;
    }
    // already decided: a repeated notice changes nothing
    if (payment.status === "approved" || payment.status === "declined" || payment.status === "error") return payment;
    if (payment.status === "expired" && word.status !== "approved") return payment;

    if (word.status !== "approved") return settled(await update({ status: word.status, settled_at: now }), false, {});

    if (word.amountCop !== undefined && word.amountCop !== payment.amount_cop) {
      // the provider charged something else: the order is not paid by it, support looks at it
      const row = payment.status === "expired" ? payment : await update({ status: "error", settled_at: now });
      return settled(row, false, { reason: "amount_mismatch", chargedCop: word.amountCop });
    }

    return settled(await update({ status: "approved", settled_at: now }), true, {});
  });
}

/**
 * A payment as it stands now. While it is open: asks the provider (at most every
 * `TOPUP_POLL_MIN_SECONDS`, or always with `force`) and settles what it hears; once it is older
 * than `ORDER_PAYMENT_PENDING_EXPIRY_MINUTES` and still open, expires it. A provider that cannot
 * be reached is not an error for the reader: the payment stays as it was.
 */
export async function refreshOrderPayment(
  ctx: AppContext,
  payment: OrderPaymentRow,
  now: Date,
  options: { force?: boolean; source?: "poll" | "sandbox"; actor: AuditActor; log: WarnLog },
): Promise<OrderPaymentRow> {
  if (!isOpen(payment)) return payment;
  const provider = ctx.payments && ctx.payments.name === payment.provider ? ctx.payments : null;
  let current = payment;

  if (provider && current.status === "pending") {
    const since = new Date(now.getTime() - TOPUP_POLL_MIN_SECONDS * 1000);
    // one asker per window, across requests
    const claimed = await ctx.db
      .updateTable("order_payments")
      .set({ last_checked_at: now })
      .where("id", "=", current.id)
      .where("status", "=", "pending")
      .$if(!options.force, (query) => query.where((eb) => eb.or([eb("last_checked_at", "is", null), eb("last_checked_at", "<=", since)])))
      .returning("id")
      .executeTakeFirst();
    if (claimed) {
      try {
        const word = await provider.fetchStatus({ providerRef: current.provider_ref, reference: current.reference });
        current = await settleOrderPayment(ctx, current.id, word, { source: options.source ?? "poll", actor: options.actor, now });
      } catch (error) {
        // the error's name and message only: a provider's answer can quote what was sent to it
        options.log.warn({ orderPaymentId: current.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "payment provider unreachable");
      }
    }
  }

  if (isOpen(current) && now.getTime() >= addMinutes(current.created_at, ORDER_PAYMENT_PENDING_EXPIRY_MINUTES).getTime()) {
    current = await settleOrderPayment(ctx, current.id, { status: "expired", raw: { reason: "timeout" } }, { source: "expiry", actor: { type: "system" }, now });
  }
  return current;
}

/** The order payment a provider's notice is about: by the provider's id, else by our `P-` reference. */
export async function findOrderPayment(db: Queryable, provider: string, notice: Pick<WebhookNotice, "providerRef" | "reference">): Promise<{ id: string } | undefined> {
  const byRef = notice.providerRef
    ? await db.selectFrom("order_payments").select("id").where("provider", "=", provider).where("provider_ref", "=", notice.providerRef).executeTakeFirst()
    : undefined;
  if (byRef) return byRef;
  if (!notice.reference || !notice.reference.startsWith("P-")) return undefined;
  return db.selectFrom("order_payments").select("id").where("provider", "=", provider).where("reference", "=", notice.reference).executeTakeFirst();
}

/* ---------- POST /me/orders/:id/pay ---------- */

export const payOrder: Handler<"orders.pay"> = async ({ member, params, ctx, now, request }) => {
  const actor = memberActor(member.id);
  const log = request.log;
  let order = await ownOrder(ctx.db, member.id, params.id);
  refuseUnlessPayable(order);
  const provider = ctx.payments ?? noProvider();

  // a payment already in flight: ask the provider first; still pending → the same page again
  const open = await openPaymentOf(ctx.db, order.id);
  if (open) {
    const current = await refreshOrderPayment(ctx, open, now, { actor, log });
    order = await ownOrder(ctx.db, member.id, order.id);
    if (isOpen(current)) return { order: await viewOf(ctx.db, order), next: nextOf(current) };
    // it was decided meanwhile: paid is refused here; a failure lets a new attempt start
    refuseUnlessPayable(order);
  }

  const created = await withTransaction(ctx.db, async (trx) => {
    const locked = await trx.selectFrom("orders").selectAll().where("id", "=", order.id).forUpdate().executeTakeFirstOrThrow();
    refuseUnlessPayable(locked);
    // two taps at once: the second finds what the first wrote
    const again = await openPaymentOf(trx, locked.id);
    if (again) return { existing: again, order: locked };

    let row: OrderPaymentRow | null = null;
    for (let attempt = 0; row === null; attempt += 1) {
      try {
        row = await withSavepoint(trx, () =>
          trx
            .insertInto("order_payments")
            .values({ order_id: locked.id, member_id: locked.member_id, provider: provider.name, reference: newReference("P-"), amount_cop: locked.total_cop, created_at: now })
            .returningAll()
            .executeTakeFirstOrThrow(),
        );
      } catch (error) {
        // a reference already taken (one in 729 million): draw again
        if (pgCode(error) === "23505" && (error as { constraint?: string }).constraint === "order_payments_reference_key" && attempt < 5) continue;
        throw error;
      }
    }
    // a new attempt after a failure puts the order back to pending
    if (locked.payment_status !== "pending") await trx.updateTable("orders").set({ payment_status: "pending" }).where("id", "=", locked.id).execute();
    await audit(trx, {
      action: "orders.payment_created",
      actor,
      target: { type: "order_payment", id: row.id },
      storeId: locked.store_id,
      ...requestOrigin(request),
      at: now,
      details: { orderId: locked.id, orderCode: locked.code, memberId: locked.member_id, reference: row.reference, amountCop: row.amount_cop, provider: provider.name },
    });
    return { row };
  });
  if (created.existing) return { order: await viewOf(ctx.db, created.order), next: nextOf(created.existing) };
  const row = created.row;
  if (!row) throw new Error("unreachable: the insert loop ends with a row");

  // the provider is called outside the transaction: a slow gateway must not hold the order's lock
  let start: CheckoutStart;
  try {
    start = await provider.createCardCheckout({
      topup: { id: row.id, reference: row.reference, amountCop: row.amount_cop, sandboxPage: orderSandboxPagePath(order.id, row.id) },
      returnUrl: orderReturnUrl(ctx, order.id),
    });
  } catch (error) {
    log.warn({ orderPaymentId: row.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "payment provider refused the order payment");
    await settleOrderPayment(ctx, row.id, { status: "error", raw: { stage: "create" } }, { source: "create", actor, now });
    return { order: await viewOf(ctx.db, await ownOrder(ctx.db, member.id, order.id)), next: { kind: "none" } };
  }

  const sent = await ctx.db
    .updateTable("order_payments")
    .set({ status: "pending", provider_ref: start.providerRef ? start.providerRef.slice(0, 128) : null, redirect_url: start.redirectUrl, last_checked_at: now })
    .where("id", "=", row.id)
    .where("status", "=", "created")
    .returningAll()
    .executeTakeFirst();
  await logPaymentEvent(ctx, { topupId: null, orderPaymentId: row.id, provider: provider.name, providerRef: start.providerRef, source: "create", status: "pending", signatureOk: null, raw: {}, now });
  // a notice can beat us here (it found the payment by its reference): answer what it decided
  const current = sent ?? (await ctx.db.selectFrom("order_payments").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow());
  return { order: await viewOf(ctx.db, await ownOrder(ctx.db, member.id, order.id)), next: sent ? { kind: "redirect", url: start.redirectUrl } : nextOf(current) };
};

/* ---------- GET /me/orders/:id/payment ---------- */

export const getOrderPayment: Handler<"orders.payment"> = async ({ member, params, ctx, now, request }) => {
  const order = await ownOrder(ctx.db, member.id, params.id);
  const open = await openPaymentOf(ctx.db, order.id);
  if (!open) return { order: await viewOf(ctx.db, order) };
  await refreshOrderPayment(ctx, open, now, { actor: memberActor(member.id), log: request.log });
  return { order: await viewOf(ctx.db, await ownOrder(ctx.db, member.id, order.id)) };
};

/* ---------- POST /me/orders/:id/pay/sandbox (development only) ---------- */

export const payOrderSandbox: Handler<"orders.paySandbox"> = async ({ member, params, body, ctx, now, request }) => {
  const provider = ctx.payments;
  // outside development the route does not exist
  if (!isSandboxProvider(provider)) throw apiError("not_found");
  const order = await ownOrder(ctx.db, member.id, params.id);
  const open = await openPaymentOf(ctx.db, order.id);
  if (open && open.provider === provider.name && open.provider_ref) {
    provider.decide(open.provider_ref, body.outcome);
    await refreshOrderPayment(ctx, open, now, { force: true, source: "sandbox", actor: memberActor(member.id), log: request.log });
  }
  // already decided, or nothing in flight: the order as it is
  return { order: await viewOf(ctx.db, await ownOrder(ctx.db, member.id, order.id)) };
};
