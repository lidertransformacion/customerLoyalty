import type { FastifyPluginAsync } from "fastify";
import type { Updateable } from "kysely";

import type { CampaignStatus } from "@/src/contract/api";

import { withTransaction, type Queryable, type Trx } from "../../db/tx";
import type { CampaignRow, CampaignsTable } from "../../db/types";
import { requestOrigin } from "../../http/auth";
import { moduleRoutes } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { campaignInput, campaignPatch, campaignStatus, idParams } from "./schemas";
import { NO_STATS, campaignView, campaignViews, toCampaignView } from "./views";

/**
 * In-app messages, v1: the admin CRUD and the numbers. The member side is
 * `selectCampaignForMember` in `select.ts`, called by `GET /me/home`; impressions, taps and
 * dismissals arrive through `POST /me/events` (events module) into `campaign_events`.
 *
 * The life of a campaign:
 *
 *   draft ──activate──▶ active ◀──activate── paused
 *     │                   │  └────pause────▶   │
 *     └──────end──────────┴────────end─────────┴──▶ ended (final)
 *
 * - A campaign is born a draft and nobody sees it until it is activated.
 * - Only `active` is ever shown, and only inside its dates. A campaign whose `endsAt` has passed
 *   keeps the status it had: the dates say it is over, nothing rewrites the row.
 * - `ended` is final. It can be read, with its numbers, and no longer edited or revived.
 * - Asking for the status a campaign already has changes nothing and writes no audit row, so a
 *   button pressed twice is one change.
 *
 * These routes are not behind the `campaigns` flag: the admin prepares messages while the switch
 * is off, and the switch decides whether Home shows them.
 */

const TRANSITIONS: Record<CampaignStatus, readonly CampaignStatus[]> = {
  draft: ["active", "ended"],
  active: ["paused", "ended"],
  paused: ["active", "ended"],
  ended: [],
};

function toDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return (a === null ? null : a.getTime()) === (b === null ? null : b.getTime());
}

/** JSON with its keys in order, so two objects that say the same compare equal however they were built. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/**
 * An impossible window is refused: one that ends before it starts, or (when the end is being set
 * now) one that is already over.
 */
function assertWindow(startsAt: Date | null, endsAt: Date | null, now: Date, endsIsNew: boolean): void {
  if (endsAt === null) return;
  if (startsAt !== null && endsAt <= startsAt) throw apiError("validation_failed", { fields: { endsAt: "out_of_range" } });
  if (endsIsNew && endsAt <= now) throw apiError("validation_failed", { fields: { endsAt: "out_of_range" } });
}

/** An audience of a store that does not exist would be an audience of nobody. */
async function assertStoresExist(db: Queryable, storeIds: readonly string[] | undefined): Promise<void> {
  if (!storeIds || storeIds.length === 0) return;
  const rows = await db.selectFrom("stores").select("id").where("id", "in", [...storeIds]).execute();
  if (rows.length !== new Set(storeIds).size) throw apiError("validation_failed", { fields: { "audience.storeIds": "unknown" } });
}

/** The row, locked: two admins (or one double click) changing the same campaign take turns. */
async function lockCampaign(trx: Trx, id: string): Promise<CampaignRow> {
  const row = await trx.selectFrom("campaigns").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
  if (!row) throw apiError("not_found");
  return row;
}

export const campaignsModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "campaigns");

  // GET /admin/campaigns: every campaign with its numbers, newest first
  routes.handle("campaigns.list", {}, async ({ ctx }) => {
    const rows = await ctx.db.selectFrom("campaigns").selectAll().orderBy("created_at", "desc").orderBy("id", "desc").execute();
    return { items: await campaignViews(ctx.db, rows) };
  });

  // POST /admin/campaigns: creates a draft
  routes.handle("campaigns.create", { body: campaignInput }, async ({ staff, body, ctx, now, request }) => {
    const startsAt = toDate(body.startsAt);
    const endsAt = toDate(body.endsAt);
    assertWindow(startsAt, endsAt, now, true);

    const row = await withTransaction(ctx.db, async (trx) => {
      await assertStoresExist(trx, body.audience.storeIds);
      const created = await trx
        .insertInto("campaigns")
        .values({
          name: body.name,
          surface: body.surface,
          status: "draft",
          content: JSON.stringify(body.content),
          cta_route: body.ctaRoute ?? null,
          image_key: body.imageKey ?? null,
          audience: JSON.stringify(body.audience),
          starts_at: startsAt,
          ends_at: endsAt,
          max_impressions_per_member: body.maxImpressionsPerMember,
          priority: body.priority ?? 0,
          excludes_control: body.excludesControl ?? true,
          created_by: staff.id,
          updated_by: staff.id,
          created_at: now,
          updated_at: now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, {
        action: "campaign.created",
        actor: { type: "staff", id: staff.id, role: staff.role },
        target: { type: "campaign", id: created.id },
        ...requestOrigin(request),
        details: { surface: created.surface, status: created.status },
      });
      return created;
    });
    return { campaign: toCampaignView(row, NO_STATS, { id: staff.id, name: staff.name }) };
  });

  // GET /admin/campaigns/:id
  routes.handle("campaigns.get", { params: idParams }, async ({ params, ctx }) => {
    const row = await ctx.db.selectFrom("campaigns").selectAll().where("id", "=", params.id).executeTakeFirst();
    if (!row) throw apiError("not_found");
    return { campaign: await campaignView(ctx.db, row) };
  });

  // PATCH /admin/campaigns/:id: edits content, audience, dates or cap
  routes.handle("campaigns.update", { params: idParams, body: campaignPatch }, async ({ staff, params, body, ctx, now, request }) => {
    if (Object.values(body).every((value) => value === undefined)) {
      throw apiError("validation_failed", { fields: { body: "required" } });
    }

    const row = await withTransaction(ctx.db, async (trx) => {
      const current = await lockCampaign(trx, params.id);
      if (current.status === "ended") throw apiError("conflict", { message: "An ended campaign can no longer be edited." });

      const patch: Updateable<CampaignsTable> = {};
      const changed: string[] = [];

      if (body.name !== undefined && body.name !== current.name) {
        patch.name = body.name;
        changed.push("name");
      }
      if (body.surface !== undefined && body.surface !== current.surface) {
        patch.surface = body.surface;
        changed.push("surface");
      }
      if (body.content !== undefined && canonical(body.content) !== canonical(current.content)) {
        patch.content = JSON.stringify(body.content);
        changed.push("content");
      }
      if (body.ctaRoute !== undefined && body.ctaRoute !== current.cta_route) {
        patch.cta_route = body.ctaRoute;
        changed.push("ctaRoute");
      }
      if (body.imageKey !== undefined && body.imageKey !== current.image_key) {
        patch.image_key = body.imageKey;
        changed.push("imageKey");
      }
      if (body.audience !== undefined && canonical(body.audience) !== canonical(current.audience)) {
        await assertStoresExist(trx, body.audience.storeIds);
        patch.audience = JSON.stringify(body.audience);
        changed.push("audience");
      }

      let startsAt = current.starts_at;
      let endsAt = current.ends_at;
      let endsIsNew = false;
      if (body.startsAt !== undefined && !sameInstant(toDate(body.startsAt), current.starts_at)) {
        startsAt = toDate(body.startsAt);
        patch.starts_at = startsAt;
        changed.push("startsAt");
      }
      if (body.endsAt !== undefined && !sameInstant(toDate(body.endsAt), current.ends_at)) {
        endsAt = toDate(body.endsAt);
        endsIsNew = true;
        patch.ends_at = endsAt;
        changed.push("endsAt");
      }
      if (changed.includes("startsAt") || changed.includes("endsAt")) assertWindow(startsAt, endsAt, now, endsIsNew);

      if (body.maxImpressionsPerMember !== undefined && body.maxImpressionsPerMember !== current.max_impressions_per_member) {
        patch.max_impressions_per_member = body.maxImpressionsPerMember;
        changed.push("maxImpressionsPerMember");
      }
      if (body.priority !== undefined && body.priority !== current.priority) {
        patch.priority = body.priority;
        changed.push("priority");
      }
      if (body.excludesControl !== undefined && body.excludesControl !== current.excludes_control) {
        patch.excludes_control = body.excludesControl;
        changed.push("excludesControl");
      }

      // the same values sent again: nothing changed, so nothing is written and nothing is audited
      if (changed.length === 0) return current;

      const updated = await trx
        .updateTable("campaigns")
        .set({ ...patch, updated_by: staff.id })
        .where("id", "=", current.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, {
        action: "campaign.updated",
        actor: { type: "staff", id: staff.id, role: staff.role },
        target: { type: "campaign", id: current.id },
        ...requestOrigin(request),
        details: { fields: changed, status: current.status },
      });
      return updated;
    });
    return { campaign: await campaignView(ctx.db, row) };
  });

  // POST /admin/campaigns/:id/status: activate, pause or end
  routes.handle("campaigns.setStatus", { params: idParams, body: campaignStatus }, async ({ staff, params, body, ctx, now, request }) => {
    const row = await withTransaction(ctx.db, async (trx) => {
      const current = await lockCampaign(trx, params.id);
      if (current.status === body.status) return current;
      if (!TRANSITIONS[current.status].includes(body.status)) {
        throw apiError("conflict", { message: `A campaign that is ${current.status} cannot become ${body.status}.` });
      }
      // going live with a window that is already over would be a campaign nobody can ever see
      if (body.status === "active" && current.ends_at !== null && current.ends_at <= now) {
        throw apiError("conflict", { message: "The campaign's window is already over.", fields: { endsAt: "out_of_range" } });
      }

      const updated = await trx
        .updateTable("campaigns")
        .set({ status: body.status, updated_by: staff.id })
        .where("id", "=", current.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, {
        action: "campaign.status_changed",
        actor: { type: "staff", id: staff.id, role: staff.role },
        target: { type: "campaign", id: current.id },
        ...requestOrigin(request),
        details: { from: current.status, to: body.status },
      });
      return updated;
    });
    return { campaign: await campaignView(ctx.db, row) };
  });
};

export default campaignsModule;
