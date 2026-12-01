import type { AdminRoutes } from "../shared";
import { registerCompositionRoute } from "./composition";
import { registerLoyaltyRoute } from "./loyalty";
import { registerOperationsRoute } from "./operations";
import { registerOverviewRoute } from "./overview";
import { registerPointsRoute } from "./points";

/**
 * The dashboard's five views (design D, parts 1 and 4.3). Each one: `resolveRange`, then every
 * query, one after another, inside one read-only REPEATABLE READ snapshot
 * (`withAnalyticsSnapshot`), so the numbers of one screen agree with each other; `scope.tookMs`
 * is the time it took. Only `operations` names people, and only it writes an audit row.
 *
 *   overview.ts     GET /admin/analytics/overview     Resumen and Sedes
 *   loyalty.ts      GET /admin/analytics/loyalty      Fidelidad
 *   points.ts       GET /admin/analytics/points       Cerezas y canjes
 *   composition.ts  GET /admin/analytics/members      Clientes (the strip) and Demografía
 *   operations.ts   GET /admin/analytics/operations   Operación
 *   common.ts       the scope, the snapshot, fidelity, the active rates, the exposure
 */
export function registerAnalyticsRoutes(routes: AdminRoutes): void {
  registerOverviewRoute(routes);
  registerLoyaltyRoute(routes);
  registerPointsRoute(routes);
  registerCompositionRoute(routes);
  registerOperationsRoute(routes);
}
