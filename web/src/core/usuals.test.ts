import type { MenuItem } from "@/src/data/menu";
import { describe, expect, it } from "vitest";

import { resolveUsuals, usualItem } from "./usuals";

const items = [{ id: "co-latte" }, { id: "co-latte-so" }, { id: "co-bowl-pollo-grande" }, { id: "co-cappuccino" }] as MenuItem[];

describe("usualItem: the menu item a usual names", () => {
  it("finds the exact item, the item a size belongs to, or the first line of a product", () => {
    expect(usualItem("co-cappuccino", items)?.id).toBe("co-cappuccino");
    expect(usualItem("co-latte-12-oz", items)?.id).toBe("co-latte");
    expect(usualItem("co-latte-so-12-oz", items)?.id).toBe("co-latte-so");
    expect(usualItem("co-bowl-pollo", items)?.id).toBe("co-bowl-pollo-grande");
    expect(usualItem("co-nothing", items)).toBeNull();
  });
});

describe("resolveUsuals", () => {
  it("keeps the server's order, joins two ids of one item and drops what the menu does not have", () => {
    const rows = resolveUsuals(
      [
        { itemId: "co-latte-12-oz", ordered: 3, looked: 0, lastOrderedAt: "2026-11-20T10:00:00.000Z" },
        { itemId: "co-cappuccino", ordered: 1, looked: 2, lastOrderedAt: null },
        { itemId: "co-latte", ordered: 1, looked: 1, lastOrderedAt: "2026-11-28T10:00:00.000Z" },
        { itemId: "co-gone", ordered: 9, looked: 0, lastOrderedAt: null },
      ],
      items,
    );
    expect(rows.map((row) => [row.item.id, row.ordered, row.looked, row.lastOrderedAt])).toEqual([
      ["co-latte", 4, 1, "2026-11-28T10:00:00.000Z"],
      ["co-cappuccino", 1, 2, null],
    ]);
  });
});
