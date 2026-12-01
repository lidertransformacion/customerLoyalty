import { useCallback, type ReactNode } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { barPath } from "../core/chart-math";
import { Caption } from "./frame";
import { useSelection, useWidth } from "./use-chart";

export type HBarRow = {
  key: string;
  label: string;
  value: number;
  /** What is printed at the end of the bar ("37", "37 · 12%"). */
  valueText: string;
  cls?: "s1" | "s2" | "s-muted";
  /** A line of text under the bar (the "x de y" between funnel steps). */
  note?: string;
};

type Props = {
  rows: readonly HBarRow[];
  title: string;
  testId: string;
  describe?: (index: number) => ReactNode;
  /** The scale's top; the largest value by default. */
  max?: number;
};

const ROW = 30;
const BAR = 12;
const NOTE = 16;

/** Horizontal bars with their labels and values: few categories, small counts, fixed order. */
export function HBarChart({ rows, title, testId, describe, max }: Props) {
  const copy = useStaffCopy().admin.state;
  const [ref, width] = useWidth<HTMLDivElement>();
  const labelW = Math.min(220, Math.max(124, width * 0.36));
  const valueW = Math.min(96, Math.max(56, width * 0.18));
  const barW = Math.max(0, width - labelW - valueW - 8);
  const top = max ?? Math.max(0, ...rows.map((r) => r.value));
  const offsets: number[] = [];
  let y = 0;
  for (const r of rows) {
    offsets.push(y);
    y += ROW + (r.note ? NOTE : 0);
  }
  const height = Math.max(ROW, y);
  const indexAt = useCallback(
    (_x: number, py: number) => {
      for (let i = offsets.length - 1; i >= 0; i -= 1) if (py >= (offsets[i] ?? 0)) return i;
      return 0;
    },
    // offsets is derived from rows
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows],
  );
  const { index, handlers, hovers } = useSelection(rows.length, indexAt);

  return (
    <figure className="adm-chart" ref={ref}>
      {width > 0 ? (
        <svg role="img" aria-label={title} width={width} height={height} {...handlers} data-testid={testId}>
          <title>{title}</title>
          {rows.map((r, i) => {
            const oy = offsets[i] ?? 0;
            const share = top > 0 ? r.value / top : 0;
            const dim = index !== null && index !== i;
            return (
              <g key={r.key} className={dim ? "dim" : undefined}>
                <text className="strong" x={0} y={oy + ROW / 2 + 4}>
                  {truncate(r.label, labelW)}
                </text>
                <g transform={`translate(${labelW} 0)`}>
                  <rect className="track" x={0} y={oy + (ROW - BAR) / 2} width={barW} height={BAR} rx={BAR / 2} />
                  {r.value > 0 ? <path className={r.cls ?? "s1"} d={barPath(oy + (ROW - BAR) / 2, share, barW, BAR, 4)} /> : null}
                </g>
                <text className="value" x={width} y={oy + ROW / 2 + 4} textAnchor="end">
                  {r.valueText}
                </text>
                {r.note ? (
                  <text x={labelW} y={oy + ROW + 9}>
                    {r.note}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : (
        <div style={{ height }} />
      )}
      {describe ? (
        <Caption hint={hovers ? copy.hoverHint : copy.tapHint} testId={`${testId}-caption`}>
          {index !== null ? describe(index) : null}
        </Caption>
      ) : null}
    </figure>
  );
}

/** Cuts a label to what fits in `width` pixels at about 6.6 px a character. */
function truncate(label: string, width: number): string {
  const fit = Math.max(4, Math.floor(width / 6.2));
  return label.length > fit ? `${label.slice(0, fit - 1)}…` : label;
}
