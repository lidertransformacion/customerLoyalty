import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { registerAnalyticsRoutes } from "./analytics";
import { registerAuditRoutes } from "./audit";
import { registerFlagRoutes } from "./flags";
import { registerInviteRoutes } from "./invites";
import { registerMemberListRoutes } from "./member-list";
import { registerMemberRoutes } from "./members";
import { registerPolicyRoutes } from "./policies";
import { registerPurchaseRoutes } from "./purchases";
import { registerRewardRoutes } from "./rewards";
import { registerStaffRoutes } from "./staff";
import { registerStoreRoutes } from "./stores";
import { registerSummaryRoutes } from "./summary";

/**
 * The admin panel: members, purchases, redemptions, staff, invite codes, flags, stores, policies, audit, summary.
 *
 * Every route here is admin-only by the contract (`http/route.ts` checks the session and the role
 * before a handler runs). One file per area:
 *
 *   members.ts    search, profile, adjustment, status (suspend, restore, delete), test and control marks
 *   purchases.ts  purchases and redemptions with filters and cursor pages; the admin's reversal and void
 *   staff.ts      the team: create, edit, deactivate, setup codes; the last admin stays
 *   invites.ts    invite codes
 *   flags.ts      feature switches and maintenance
 *   stores.ts     the houses: pilot on and off, order, active
 *   policies.ts   policy versions: published, never edited
 *   audit.ts      reading the audit log
 *   summary.ts    the numbers of day one, by day and by store (its cells also feed the dashboard)
 *   analytics/    the dashboard: overview, loyalty, points, composition, operations (0002)
 *   member-list.ts  the whole member list with filters and sorts, and its CSV (0002)
 *   rewards.ts    what each reward is worth in pesos (0002)
 *   shared.ts     the audit origin, the member row, the typed reason
 *
 * Rules every handler keeps:
 * - A change and its audit line are one transaction. A read that shows members or their movements
 *   (search, profile, purchases, redemptions, audit, summary) writes its line before it answers.
 * - A cedula is searched by its keyed hash, exact match only, and arrives in a POST body. It is
 *   never logged, audited or put in an error. A typed reason that carries one is refused.
 * - Anything about one member runs inside the member lock; time is the handler's `now`.
 */
export const adminModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "admin");

  registerMemberRoutes(routes); // /admin/members/search, /admin/members/:id (+ adjustments, status)
  registerPurchaseRoutes(routes); // /admin/purchases (+ :id/reverse), /admin/redemptions (+ :id/void)
  registerStaffRoutes(routes); // /admin/staff (+ :id, :id/setup-code)
  registerInviteRoutes(routes); // /admin/invite-codes (+ :id)
  registerFlagRoutes(routes); // /admin/flags (+ :key)
  registerStoreRoutes(routes); // /admin/stores (+ :id)
  registerPolicyRoutes(routes); // /admin/policies
  registerAuditRoutes(routes); // /admin/audit
  registerSummaryRoutes(routes); // /admin/summary
  // 0002: the dashboard, the member list and the peso value of the rewards
  registerAnalyticsRoutes(routes); // /admin/analytics/{overview,loyalty,points,members,operations}
  registerMemberListRoutes(routes); // /admin/members/list, /admin/members/export
  registerRewardRoutes(routes); // /admin/rewards (+ :id)
};

export default adminModule;
