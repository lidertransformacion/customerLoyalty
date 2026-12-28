import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MyProductRatingsResponse, ProductRatingResponse } from "@/src/contract/api";
import { FEEDBACK_COMMENT_MAX_LENGTH, PRODUCT_RATING_MAX_PER_DAY } from "@/src/data/rules";

import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { fakeClaude, jsonMessage, type FakeClaude } from "../helpers/claude";
import { makeMember, memberClient, setFlag } from "../helpers/factories";

let t: TestApp;
let claude: FakeClaude;

beforeAll(async () => {
  claude = fakeClaude(jsonMessage({ sentiment: "positive", score: 0.9, topics: ["sabor"], urgency: "none", summary: "Le encantó." }));
  t = await createTestApp({ claude });
  await setFlag(t, "feedback", true);
  await setFlag(t, "ai_sentiment", true);
});

afterAll(() => t.close());

beforeEach(() => {
  t.clock.reset();
  claude.calls.length = 0;
});

type Guest = { id: string; client: TestClient };

async function guest(): Promise<Guest> {
  const member = await makeMember(t, { name: "Laura Gómez Pérez" });
  return { id: member.row.id, client: await memberClient(t, member.row.id) };
}

function rate(who: Guest, body: object) {
  return who.client.post<ProductRatingResponse>("/me/product-ratings", body);
}

function mine(who: Guest) {
  return who.client.get<MyProductRatingsResponse>("/me/product-ratings");
}

describe("POST /me/product-ratings and GET /me/product-ratings", () => {
  it("stores stars and a word for a product, lists the newest rating of each product newest first, and audits item and stars only", async () => {
    const who = await guest();
    const latte = await rate(who, { itemId: "co-latte-12-oz", rating: 5, comment: "  Muy   rico, volvería  " });
    expect(latte.status).toBe(201);
    expect(latte.body.rating).toMatchObject({ itemId: "co-latte-12-oz", rating: 5, comment: "Muy rico, volvería" });
    t.clock.advance(1_000);
    const croissant = await rate(who, { itemId: "co-croissant", rating: 3 });
    expect(croissant.status).toBe(201);
    expect(croissant.body.rating.comment).toBeNull();
    t.clock.advance(1_000);
    // rating the latte again is a new row; the newest one counts
    const again = await rate(who, { itemId: "co-latte-12-oz", rating: 2, comment: "" });
    expect(again.status).toBe(201);
    expect(again.body.rating.id).not.toBe(latte.body.rating.id);
    expect(again.body.rating.comment).toBeNull();

    const listed = await mine(who);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item) => [item.itemId, item.rating, item.id])).toEqual([
      ["co-latte-12-oz", 2, again.body.rating.id],
      ["co-croissant", 3, croissant.body.rating.id],
    ]);

    const rows = await t.db.selectFrom("product_ratings").selectAll().where("member_id", "=", who.id).execute();
    expect(rows).toHaveLength(3);

    const lines = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.product_rated").where("actor_id", "=", who.id).orderBy("id").execute();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ actor_type: "member", target_type: "product_rating", target_id: latte.body.rating.id, store_id: null });
    expect(lines[0]!.details).toEqual({ itemId: "co-latte-12-oz", rating: 5 });
    expect(JSON.stringify(lines.map((line) => line.details))).not.toContain("rico");
  });

  it("never raises an alert and never goes to the model, however low the stars or whatever the comment", async () => {
    const who = await guest();
    const res = await rate(who, { itemId: "co-flat-white", rating: 1, comment: "Llegó frío y con leche entera, hay que arreglarlo" });
    expect(res.status).toBe(201);
    await t.ctx.ai.drainFeedback();
    expect(claude.calls).toHaveLength(0);
    expect(await t.db.selectFrom("feedback_alerts").selectAll().where("member_id", "=", who.id).execute()).toEqual([]);
    expect(await t.db.selectFrom("feedback").selectAll().where("member_id", "=", who.id).execute()).toEqual([]);
  });

  it("refuses a comment that is too long, stars out of range, and an item id that is not the menu's", async () => {
    const who = await guest();
    const long = await rate(who, { itemId: "co-latte-12-oz", rating: 4, comment: "a".repeat(FEEDBACK_COMMENT_MAX_LENGTH + 1) });
    expect(long.status).toBe(400);
    expect(long.error).toMatchObject({ code: "validation_failed", fields: { comment: "too_long" } });
    expect((await rate(who, { itemId: "co-latte-12-oz", rating: 4, comment: "a".repeat(FEEDBACK_COMMENT_MAX_LENGTH) })).status).toBe(201);

    for (const rating of [0, 6, 2.5, null]) {
      const res = await rate(who, { itemId: "co-latte-12-oz", rating });
      expect(res.status, `rating ${rating}`).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    for (const itemId of ["", "Latte", "co latte", "-latte", "a".repeat(65)]) {
      const res = await rate(who, { itemId, rating: 4 });
      expect(res.status, `item ${itemId}`).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { itemId: expect.any(String) } });
    }
    expect((await rate(who, { itemId: "co-latte-12-oz", rating: 4, storeId: "calle-93" })).status).toBe(400);
  });

  it("takes at most the day's allowance, then 429 rate_limited until the oldest one is a day old", async () => {
    const who = await guest();
    for (let i = 0; i < PRODUCT_RATING_MAX_PER_DAY; i += 1) {
      t.clock.advance(60_000);
      expect((await rate(who, { itemId: `item-${i}`, rating: 4 })).status).toBe(201);
    }
    const refused = await rate(who, { itemId: "one-more", rating: 4 });
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("rate_limited");
    expect(refused.error?.retryAfter).toBeGreaterThan(0);
    expect(refused.headers["retry-after"]).toBeDefined();
    expect((await mine(who)).body.items).toHaveLength(PRODUCT_RATING_MAX_PER_DAY);

    // the oldest rating was made a minute after the clock started; a day after it, one slot is free again
    t.clock.advance(24 * 3_600_000 - (PRODUCT_RATING_MAX_PER_DAY - 1) * 60_000 - 1_000);
    expect((await rate(who, { itemId: "still-too-soon", rating: 4 })).status).toBe(429);
    t.clock.advance(2_000);
    expect((await rate(who, { itemId: "one-more", rating: 4 })).status).toBe(201);
    expect((await rate(who, { itemId: "and-another", rating: 4 })).status).toBe(429);
  });

  it("asks for a session, and answers 403 feature_off while the flag is off", async () => {
    expect((await t.client().post("/me/product-ratings", { itemId: "co-latte-12-oz", rating: 4 })).status).toBe(401);
    expect((await t.client().get("/me/product-ratings")).status).toBe(401);
    const who = await guest();
    await setFlag(t, "feedback", false);
    try {
      for (const res of [await rate(who, { itemId: "co-latte-12-oz", rating: 4 }), await mine(who)]) {
        expect(res.status).toBe(403);
        expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "feedback" } });
      }
    } finally {
      await setFlag(t, "feedback", true);
    }
  });
});
