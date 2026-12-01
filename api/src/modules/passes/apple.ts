import { sql } from "kysely";
import type { FastifyRequest } from "fastify";

import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { apiError } from "../../lib/errors";
import { PKPASS_CONTENT_TYPE } from "../../passes/apple";
import { passBySerial } from "../../passes/store";
import type { WalletPassRow } from "../../db/types";

/**
 * Apple's pass web service (`webServiceURL` = `<origin>/api/v1/passes/apple`), the five calls Apple
 * Wallet makes on its own: register and unregister a device, list what changed, download the pass
 * as it is now, send log lines. No cookie and no Origin (CSRF is skipped for these routes in
 * `app.ts`); the calls about one pass carry `Authorization: ApplePass <token>`, compared in
 * constant time with the token derived from the pass's serial.
 *
 * Answers as Apple's documentation asks: 201 for a new registration and 200 for a known one,
 * 204 when no pass changed, 304 when the pass did not change, 401 for a bad token. A server
 * without Apple configured, or another pass type, is 404.
 */

/** The pass type must be the one this server signs for. */
function assertOurPassType(ctx: AppContext, passTypeId: string): void {
  if (!ctx.passes.appleConfigured || passTypeId !== ctx.passes.applePassTypeId) throw apiError("not_found");
}

/** The pass behind `serial`, when the request carries its token. 401 otherwise, the same for a serial that does not exist. */
async function authorisedPass(ctx: AppContext, request: FastifyRequest, serial: string): Promise<WalletPassRow> {
  const header = request.headers.authorization;
  const token = typeof header === "string" && header.startsWith("ApplePass ") ? header.slice("ApplePass ".length).trim() : "";
  const cardCodes = ctx.passes.cardCodes;
  // the token is checked before the lookup, so a wrong one never tells whether the serial exists
  if (!cardCodes || !token || !cardCodes.appleTokenMatches(serial, token)) throw apiError("unauthenticated", { message: "The pass's ApplePass token is missing or wrong." });
  const pass = await passBySerial(ctx.db, serial);
  if (!pass) throw apiError("unauthenticated", { message: "The pass's ApplePass token is missing or wrong." });
  return pass;
}

/** `POST /passes/apple/v1/devices/:deviceId/registrations/:passTypeId/:serial` */
export const registerDevice: Handler<"passes.appleRegister"> = async ({ ctx, params, body, request, reply }) => {
  assertOurPassType(ctx, params.passTypeId);
  const pass = await authorisedPass(ctx, request, params.serial);
  await ctx.db
    .insertInto("apple_pass_devices")
    .values({ device_id: params.deviceId, push_token: body.pushToken })
    .onConflict((oc) => oc.column("device_id").doUpdateSet({ push_token: body.pushToken }))
    .execute();
  const inserted = await ctx.db
    .insertInto("apple_pass_registrations")
    .values({ device_id: params.deviceId, serial: pass.serial })
    .onConflict((oc) => oc.columns(["device_id", "serial"]).doNothing())
    .executeTakeFirst();
  const created = Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0;
  reply.code(created ? 201 : 200).send();
};

/** `DELETE /passes/apple/v1/devices/:deviceId/registrations/:passTypeId/:serial` */
export const unregisterDevice: Handler<"passes.appleUnregister"> = async ({ ctx, params, request, reply }) => {
  assertOurPassType(ctx, params.passTypeId);
  const pass = await authorisedPass(ctx, request, params.serial);
  await ctx.db.deleteFrom("apple_pass_registrations").where("device_id", "=", params.deviceId).where("serial", "=", pass.serial).execute();
  // a device with no pass of ours left is forgotten, push token and all
  await ctx.db
    .deleteFrom("apple_pass_devices")
    .where("device_id", "=", params.deviceId)
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom("apple_pass_registrations").select("serial").where("apple_pass_registrations.device_id", "=", params.deviceId))))
    .execute();
  reply.code(200).send();
};

/** `GET /passes/apple/v1/devices/:deviceId/registrations/:passTypeId?passesUpdatedSince=<tag>` */
export const changedSerials: Handler<"passes.appleSerials"> = async ({ ctx, params, query, reply }) => {
  assertOurPassType(ctx, params.passTypeId);
  // the tag is microseconds since the epoch, compared as integers: no rounding, no repeat
  const micros = sql<string>`(extract(epoch from wallet_passes.updated_at) * 1000000)::bigint`;
  let select = ctx.db
    .selectFrom("apple_pass_registrations")
    .innerJoin("wallet_passes", "wallet_passes.serial", "apple_pass_registrations.serial")
    .select(["wallet_passes.serial", micros.as("tag")])
    .where("apple_pass_registrations.device_id", "=", params.deviceId);
  if (query.passesUpdatedSince !== undefined) select = select.where(micros, ">", sql<string>`${query.passesUpdatedSince}::bigint`);
  const rows = await select.orderBy("wallet_passes.serial").execute();
  if (rows.length === 0) {
    reply.code(204).send();
    return undefined as never;
  }
  const last = rows.reduce((max, row) => (BigInt(row.tag) > max ? BigInt(row.tag) : max), 0n);
  return { serialNumbers: rows.map((row) => row.serial), lastUpdated: last.toString() };
};

/** `GET /passes/apple/v1/passes/:passTypeId/:serial`: the pass as it is now. */
export const latestPass: Handler<"passes.appleLatest"> = async ({ ctx, params, request, reply }) => {
  assertOurPassType(ctx, params.passTypeId);
  const pass = await authorisedPass(ctx, request, params.serial);
  const lastModified = new Date(Math.floor(pass.updated_at.getTime() / 1000) * 1000);
  const since = request.headers["if-modified-since"];
  if (typeof since === "string") {
    const at = Date.parse(since);
    if (Number.isFinite(at) && lastModified.getTime() <= at) {
      reply.code(304).header("last-modified", lastModified.toUTCString()).send();
      return undefined;
    }
  }
  const file = await ctx.passes.applePass(ctx.db, pass);
  reply.type(PKPASS_CONTENT_TYPE).header("last-modified", lastModified.toUTCString());
  return file;
};

/** `POST /passes/apple/v1/log`: what the device says went wrong. A few short lines, at warn. */
export const deviceLog: Handler<"passes.appleLog"> = async ({ body, request, reply }) => {
  // an Apple log line names the pass type, the serial (random) and the URL; never a person. Kept short anyway.
  const lines = body.logs.slice(0, 10).map((line) => line.replace(/ApplePass\s+\S+/g, "ApplePass [redacted]").slice(0, 300));
  request.log.warn({ appleWalletLog: lines, lines: body.logs.length }, "apple wallet device log");
  reply.code(200).send();
};
