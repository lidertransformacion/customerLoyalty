import type { MenuItem } from "@/src/data/menu";

import type { Catalog } from "./catalog";
import { colombiaGroups } from "./colombia";

/**
 * The grouping the minimal menu reads, cut down for the loyalty app.
 *
 * The menu layout comes from the `menuColombia` branch, where this module also builds the
 * Santiago de Chile catalogue. The loyalty app serves Colombia only, so here it keeps just
 * the part the Colombian menu calls (`groupsOf` and `Group`) under the same path, and the
 * sheets, the search and the product page stay the same files as in that branch.
 */

/** A printed product with every size or blend it is sold in. */
export type Group = { id: string; chapterId: string; lines: MenuItem[] };

/** The products of one chapter, in the menu's order, each with its lines from the catalog given (translated or not). */
export function groupsOf(catalog: Catalog, chapterId: string): Group[] {
  return colombiaGroups(catalog, chapterId);
}
