import { motion } from "motion/react";

import type { HomePick } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";

import { photoSpec } from "../core/photos";
import { visualFor } from "../core/visuals";
import { useCopy } from "../i18n";
import { Press } from "../ui/press";

type Copy = ReturnType<typeof useCopy>;

/** The sentence of a pick's reason; an unknown key reads «Para ti». */
export function reasonText(copy: Copy, reason: string): string {
  const reasons = copy.taste.reasons as Record<string, string>;
  return reasons[reason] ?? copy.taste.reasons.fallback;
}

/** The picture of a line of the menu: its studio photograph, else its bag, else its chapter. */
export function itemImage(item: MenuItem): string {
  if (item.studio) return photoSpec(item.studio).src;
  const visual = visualFor(item);
  return visual.kind === "photo" ? visual.photo.src : visual.src;
}

/** One pick as a row: photograph, name, price and why. The thanks of the quiz shows three. */
export function PickRow({ item, pick, price, index, onOpen }: { item: MenuItem; pick: HomePick; price: string; index: number; onOpen: () => void }) {
  const copy = useCopy();
  return (
    <motion.div initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: 0.25 + index * 0.12, type: "spring", stiffness: 260, damping: 24 }}>
      <Press quiet className="tq-pick" onClick={onOpen} data-testid={`taste-pick-${item.id}`}>
        <span className="tq-pick-photo">
          <img src={itemImage(item)} alt="" />
        </span>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="serif" style={{ display: "block", fontSize: 19, lineHeight: 1.15 }}>{item.name}</span>
          <span style={{ display: "block", fontSize: 13, color: "var(--smoke)", marginTop: 2 }}>{price}</span>
          <span className="tq-reason" data-testid={`taste-pick-reason-${item.id}`}>{reasonText(copy, pick.reason)}</span>
        </span>
      </Press>
    </motion.div>
  );
}
