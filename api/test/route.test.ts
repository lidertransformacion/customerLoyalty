import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { API_PREFIX, CSRF_HEADER, type RouteId } from "@/src/contract/api";

import { withTransaction } from "../src/db/tx";
import { closeSession, openMemberSession } from "../src/http/auth";
import { moduleRoutes, type Handler } from "../src/http/route";
import { apiError, toApiError } from "../src/lib/errors";
import { createSession } from "../src/lib/session";
import { z } from "../src/lib/validate";
import { createTestApp, type TestApp } from "./helpers/app";
import { TEST_ORIGIN } from "./helpers/env";
import { makeMember } from "./helpers/factories";

/**
 * How a track writes a handler, proved on a scratch Fastify instance that shares the test app's
 * context: the real application registers every contract route itself (as a stub or for real),
 * so a second registration there is refused.
 */

let t: TestApp;
let scratch: FastifyInstance;

beforeAll(async () => {
  t = await createTestApp();
  scratch = Fastify();
  scratch.decorate("ctx", t.ctx);
  scratch.decorate("contractRoutes", new Map<RouteId, { implemented: boolean }>());
  scratch.setErrorHandler((error, _request, reply) => {
    const known = toApiError(error);
    return reply.code(known.status).send(known.toBody());
  });
  await scratch.register(
    async (app) => {
      const auth = moduleRoutes(app, "auth");
      // A 204 route written the natural way: an async function that returns nothing. With
      // `Promise<undefined>` as the handler type this did not compile.
      const logout: Handler<"auth.logout"> = async ({ request, reply }) => {
        await closeSession(request, reply, "member");
      };
      auth.handle("auth.logout", {}, logout);

      // A sign-in as the tracks write it: the session is opened inside the transaction. The test
      // sends the member id where the cedula goes and says in `password` how the request ends.
      auth.handle("auth.login", { body: z.object({ cedula: z.string(), password: z.string() }) }, async ({ body, ctx, request, reply }) => {
        await withTransaction(ctx.db, async (trx) => {
          await openMemberSession(request, reply, body.cedula, trx);
          if (body.password === "the transaction fails") throw apiError("unavailable");
        });
        if (body.password === "refused after the commit") throw apiError("account_suspended");
        return { member: { id: body.cedula } } as never;
      });

      const me = moduleRoutes(app, "me");
      me.handle("me.removeContact", { params: z.object({ id: z.uuid() }) }, async () => {});
      me.handle(
        "me.changePassword",
        { body: z.object({ currentPassword: z.string(), newPassword: z.string() }) },
        async ({ body }) => {
          expect(typeof body.newPassword).toBe("string");
        },
      );

      // @ts-expect-error a module cannot register another module's route
      expect(() => me.stub("auth.login")).toThrow('belongs to module "auth"');
      // @ts-expect-error a route with a body must be given its schema
      const missing = () => me.handle("me.update", {}, async () => ({}) as never);
      expect(typeof missing).toBe("function");
      expect(() => auth.stub("auth.logout")).toThrow("registered twice");
    },
    { prefix: API_PREFIX },
  );
  await scratch.ready();
});

afterAll(async () => {
  await scratch.close();
  await t.close();
});

const headers = { origin: TEST_ORIGIN, [CSRF_HEADER]: "1" };

describe("a handler as a track writes it", () => {
  it("a route with no answer body is 204 with nothing in it, and can still set a cookie", async () => {
    const member = await makeMember(t);
    const session = await createSession(t.db, { kind: "member", memberId: member.row.id }, t.clock.now());
    const res = await scratch.inject({ method: "POST", url: `${API_PREFIX}/auth/logout`, headers: { ...headers, cookie: `lbt_session=${session.token}` } });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    expect(String(res.headers["set-cookie"])).toMatch(/^lbt_session=; Path=\/; Max-Age=0/);
    const row = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("id", "=", session.id).executeTakeFirstOrThrow();
    expect(row.revoked_reason).toBe("logout");
  });

  it("a session opened inside a transaction gets its cookie only when the handler returns", async () => {
    const member = await makeMember(t);
    const signIn = (password: string) => scratch.inject({ method: "POST", url: `${API_PREFIX}/auth/login`, headers, payload: { cedula: member.row.id, password } });
    const sessions = async () => (await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).execute()).length;

    // rolled back: no session, and no cookie pointing at one that does not exist
    const failed = await signIn("the transaction fails");
    expect(failed.statusCode).toBe(503);
    expect(failed.headers["set-cookie"]).toBeUndefined();
    expect(await sessions()).toBe(0);

    // committed, then refused: the answer is a refusal, so it carries no cookie either
    const refused = await signIn("refused after the commit");
    expect(refused.statusCode).toBe(403);
    expect(refused.headers["set-cookie"]).toBeUndefined();

    const signedIn = await signIn("fine");
    expect(signedIn.statusCode).toBe(200);
    expect(String(signedIn.headers["set-cookie"])).toMatch(/^lbt_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; .*HttpOnly; SameSite=Lax$/);
  });

  it("a member route with no body answers 204 to its owner and 401 to anybody else", async () => {
    const member = await makeMember(t);
    const session = await createSession(t.db, { kind: "member", memberId: member.row.id }, t.clock.now());
    const url = `${API_PREFIX}/me/contacts/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e`;
    expect((await scratch.inject({ method: "DELETE", url, headers: { ...headers, cookie: `lbt_session=${session.token}` } })).statusCode).toBe(204);
    expect((await scratch.inject({ method: "DELETE", url, headers })).statusCode).toBe(401);
  });

  it("the body arrives parsed and typed, and the route is marked as written", async () => {
    const member = await makeMember(t);
    const session = await createSession(t.db, { kind: "member", memberId: member.row.id }, t.clock.now());
    const res = await scratch.inject({
      method: "POST",
      url: `${API_PREFIX}/me/password`,
      headers: { ...headers, cookie: `lbt_session=${session.token}` },
      payload: { currentPassword: "a", newPassword: "b" },
    });
    expect(res.statusCode).toBe(204);
    expect(scratch.contractRoutes.get("me.changePassword")).toEqual({ implemented: true });
  });
});
