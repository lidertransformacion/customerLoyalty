import type { RouteId } from "@/src/contract/api";

/**
 * Routes of the contract that may still be a stub (`routes.stub(id)`, 501) while a round is being
 * written.
 *
 * A round that adds routes to `ROUTES` before their handlers exist lists them here, so the tracks
 * writing them work against a green suite (the 0002 round listed fourteen). The foundation empties
 * it when the round is integrated: `test/journey.test.ts` then fails on any stub, and on this list
 * not being empty. Empty since the a3 integration of 30 November 2026.
 */
export const PENDING_ROUTES: readonly RouteId[] = [];
