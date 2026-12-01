import { useCallback, type ReactNode } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { heatStep } from "../core/chart-math";
import { Caption } from "./frame";
import { useSelection, useWidth } from "./use-chart";

export type HeatRow = { key: string; label: string; size: string; cells: readonly ({ text: string; share: number } | null)[] };

/** A heat grid: rows of cohorts, columns of months after; each cell prints its "x de y". */
export function HeatGrid({ rows, columns, title, testId, describe }: { rows: readonly HeatRow[]; columns: readonly string[]; title: string; testId: string; describe: (row: number, col: number) => ReactNode }) {
  const copy = useStaffCopy().admin.state;
  const [ref, width] = useWidth<HTMLDivElement>();
  const labelW = Math.min(120, Math.max(84, width * 0.2));
  const cols = columns.length;
  const cellW = cols > 0 ? Math.max(0, (width - labelW) / cols) : 0;
  const rowH = 38;
  const headH = 22;
  const height = headH + rows.length * rowH;
  const flat = cols * rows.length;
  const indexAt = useCallback(
    (x: number, y: number) => {
      if (x < labelW || y < headH) return -1;
      const c = Math.min(cols - 1, Math.floor((x - labelW) / Math.max(1, cellW)));
      const r = Math.min(rows.length - 1, Math.floor((y - headH) / rowH));
      return r * cols + c;
    },
    [labelW, cellW, cols, rows.length],
  );
  const { index, handlers, hovers } = useSelection(flat, indexAt);
  const showText = cellW >= 52;

  return (
    <figure className="adm-chart" ref={ref}>
      {width > 0 ? (
        <svg role="img" aria-label={title} width={width} height={height} {...handlers} data-testid={testId}>
          <title>{title}</title>
          {columns.map((c, i) => (
            <text key={c} x={labelW + i * cellW + cellW / 2} y={14} textAnchor="middle">
              {c}
            </text>
          ))}
          {rows.map((row, r) => (
            <g key={row.key} transform={`translate(0 ${headH + r * rowH})`}>
              <text className="strong" x={0} y={16}>
                {row.label}
              </text>
              <text x={0} y={30}>
                {row.size}
              </text>
              {row.cells.map((cell, c) => {
                const step = heatStep(cell ? cell.share : null);
                const selected = index === r * cols + c;
                return (
                  <g key={c}>
                    <rect
                      className={step === null ? "heat-null" : `heat${step}`}
                      x={labelW + c * cellW + 1}
                      y={1}
                      width={Math.max(0, cellW - 2)}
                      height={rowH - 2}
                      rx={6}
                      stroke={selected ? "var(--ink)" : "none"}
                      strokeWidth={selected ? 1.5 : 0}
                    />
                    {showText || !cell ? (
                      <text x={labelW + c * cellW + cellW / 2} y={rowH / 2 + 4} textAnchor="middle" className={step !== null && step >= 4 ? "on-dark" : undefined}>
                        {cell ? cell.text : "—"}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </g>
          ))}
        </svg>
      ) : (
        <div style={{ height }} />
      )}
      <Caption hint={hovers ? copy.hoverHint : copy.tapHint} testId={`${testId}-caption`}>
        {index !== null ? describe(Math.floor(index / Math.max(1, cols)), index % Math.max(1, cols)) : null}
      </Caption>
    </figure>
  );
}
