import { useCallback, type ReactNode } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { stackSegments } from "../core/chart-math";
import { Caption } from "./frame";
import { useSelection, useWidth } from "./use-chart";

export type StackPart = { key: string; label: string; value: number; valueText: string; cls: `seq${0 | 1 | 2 | 3 | 4}` };

const SWATCH: Record<string, string> = { seq0: "#5a2f1b", seq1: "#7a4328", seq2: "#a86f4f", seq3: "#cfa385", seq4: "var(--line)" };

/** One stacked bar in ordered segments (parts of a whole), with a legend that carries the numbers. */
export function StackedBar({ parts, title, testId, describe }: { parts: readonly StackPart[]; title: string; testId: string; describe: (index: number) => ReactNode }) {
  const copy = useStaffCopy().admin.state;
  const [ref, width] = useWidth<HTMLDivElement>();
  const segments = stackSegments(
    parts.map((p) => p.value),
    width,
  );
  const indexAt = useCallback(
    (x: number) => {
      const hit = segments.find((s) => x >= s.x && x <= s.x + s.width + 2);
      return hit ? hit.index : -1;
    },
    [segments],
  );
  const { index, handlers, hovers } = useSelection(parts.length, indexAt);
  const height = 28;

  return (
    <figure className="adm-chart" ref={ref}>
      {width > 0 ? (
        <svg role="img" aria-label={title} width={width} height={height} {...handlers} data-testid={testId}>
          <title>{title}</title>
          {segments.length === 0 ? <rect className="track" x={0} y={0} width={width} height={height} rx={8} /> : null}
          {segments.map((s, i) => {
            const part = parts[s.index]!;
            const first = i === 0;
            const last = i === segments.length - 1;
            return (
              <path
                key={part.key}
                className={`${part.cls}${index !== null && index !== s.index ? " dim" : ""}`}
                d={roundedSegment(s.x, s.width, height, first ? 8 : 2, last ? 8 : 2)}
              />
            );
          })}
        </svg>
      ) : (
        <div style={{ height }} />
      )}
      <ul className="adm-legend" style={{ marginTop: 12 }}>
        {parts.map((p) => (
          <li key={p.key}>
            <span className="adm-swatch" style={{ background: SWATCH[p.cls] }} aria-hidden="true" />
            {p.label}: <strong>{p.valueText}</strong>
          </li>
        ))}
      </ul>
      <Caption hint={hovers ? copy.hoverHint : copy.tapHint} testId={`${testId}-caption`}>
        {index !== null ? describe(index) : null}
      </Caption>
    </figure>
  );
}

function roundedSegment(x: number, w: number, h: number, rl: number, rr: number): string {
  const l = Math.min(rl, w / 2, h / 2);
  const r = Math.min(rr, w / 2, h / 2);
  return `M${x + l} 0H${x + w - r}Q${x + w} 0 ${x + w} ${r}V${h - r}Q${x + w} ${h} ${x + w - r} ${h}H${x + l}Q${x} ${h} ${x} ${h - l}V${l}Q${x} 0 ${x + l} 0Z`;
}
