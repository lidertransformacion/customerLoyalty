import { motion } from "motion/react";
import { useId } from "react";

import { Glass } from "./glass";
import { Press } from "./press";

type Segment<T extends string> = { id: T; label: string };

type Props<T extends string> = {
  items: readonly Segment<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  testId: string;
};

/**
 * A segmented control in Liquid Glass: the sections of a screen, one at a time. The chosen one sits
 * on a pill of ink that slides under the thumb.
 */
export function Segments<T extends string>({ items, value, onChange, label, testId }: Props<T>) {
  const pill = useId();
  return (
    <Glass strong pill className="segments" role="tablist" aria-label={label} data-testid={testId}>
      {items.map((item) => {
        const active = item.id === value;
        return (
          <Press
            key={item.id}
            quiet
            role="tab"
            aria-selected={active}
            className={active ? "segment active" : "segment"}
            onClick={() => {
              if (!active) onChange(item.id);
            }}
            data-testid={`${testId}-${item.id}`}
          >
            {active ? <motion.span layoutId={pill} className="segment-pill" transition={{ type: "spring", stiffness: 420, damping: 34 }} /> : null}
            <span className="segment-label">{item.label}</span>
          </Press>
        );
      })}
    </Glass>
  );
}
