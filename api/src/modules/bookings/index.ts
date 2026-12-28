import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { bookingsBoard } from "./board";
import { cancelBooking, createBooking, myBookings } from "./member";
import { createBookingBody, idParam } from "./schemas";

/**
 * «Reservas» (schema 17, `migrations/0017_bookings_product_ratings.sql`, flag `bookings`).
 *
 * - The member (`member.ts`): `POST /me/bookings` holds a table at a house, now, for a few people
 *   (the house keeps it `BOOKING_HOLD_MINUTES`); `GET /me/bookings` shows the open one and the
 *   recent ones; `DELETE /me/bookings/:id` gives it back.
 * - The house (`board.ts`), cashier, lead or admin at the session's store: `GET /bookings/board`,
 *   the day's bookings with the member's first name.
 *
 * A booking never moves cerezas and never touches the books. Coworking and the meeting room are on
 * their way: `BOOKING_KINDS` only knows `table`, and the app says so.
 */
export const bookingsModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "bookings");

  routes.handle("bookings.create", { body: createBookingBody }, createBooking); // POST /me/bookings
  routes.handle("bookings.mine", {}, myBookings); // GET /me/bookings
  routes.handle("bookings.cancel", { params: idParam }, cancelBooking); // DELETE /me/bookings/:id
  routes.handle("bookings.board", {}, bookingsBoard); // GET /bookings/board
};

export default bookingsModule;
