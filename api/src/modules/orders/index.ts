import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { accept, board, cancel, deliver, giveBack, print, setPrinter } from "./board";
import { cancelMine, createOrder, myOrders } from "./member";
import { getOrderPayment, payOrder, payOrderSandbox } from "./payments";
import { boardQuery, cancelOrderBody, createOrderBody, idParam, payOrderSandboxBody, printOrderBody, setPrinterBody } from "./schemas";

/**
 * Orders from the menu and the comandas board (schema 4, `migrations/0004_orders_comandas.sql`).
 *
 * - The member (`member.ts`): `POST /me/orders` sends an order to a pilot store (flag `table_order`),
 *   `GET /me/orders` follows it (Recibido → Entregado / Anulado).
 * - Schema 18 (`payments.ts`): an order sent with `payment: "card"` is paid from the phone at the
 *   wallet's provider (flag `payments`): `POST /me/orders/:id/pay` starts it, `GET /me/orders/:id/payment`
 *   follows it, `POST /me/orders/:id/pay/sandbox` decides it in development.
 * - The bar (`board.ts`), cashier, lead or admin at the session's store: `GET /orders/board`, deliver,
 *   give back, cancel with a reason, claim or record a printed ticket; a lead or the admin sets the
 *   store's printer.
 *
 * An order never moves cerezas and never touches the books: the cashier registers the purchase at
 * `/barra` once the till has charged it.
 */
export const ordersModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "orders");

  routes.handle("orders.create", { body: createOrderBody }, createOrder); // POST /me/orders
  routes.handle("orders.mine", {}, myOrders); // GET /me/orders
  routes.handle("orders.cancelMine", { params: idParam }, cancelMine); // POST /me/orders/:id/cancel (schema 21)
  routes.handle("orders.pay", { params: idParam }, payOrder); // POST /me/orders/:id/pay
  routes.handle("orders.payment", { params: idParam }, getOrderPayment); // GET /me/orders/:id/payment
  routes.handle("orders.paySandbox", { params: idParam, body: payOrderSandboxBody }, payOrderSandbox); // POST /me/orders/:id/pay/sandbox
  routes.handle("orders.board", { query: boardQuery }, board); // GET /orders/board
  routes.handle("orders.accept", { params: idParam }, accept); // POST /orders/:id/accept (schema 21)
  routes.handle("orders.deliver", { params: idParam }, deliver); // POST /orders/:id/deliver
  routes.handle("orders.giveBack", { params: idParam }, giveBack); // POST /orders/:id/return
  routes.handle("orders.cancel", { params: idParam, body: cancelOrderBody }, cancel); // POST /orders/:id/cancel
  routes.handle("orders.print", { params: idParam, body: printOrderBody }, print); // POST /orders/:id/print
  routes.handle("orders.setPrinter", { body: setPrinterBody }, setPrinter); // PUT /orders/printer
};

export default ordersModule;
