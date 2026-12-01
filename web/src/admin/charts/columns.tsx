import { useCallback, type ReactNode } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { bandAt, bands, column, columnPath, linear, niceDomain, subBands } from "../core/chart-math";
import { Caption } from "./frame";
import { labelStep, useSelection, useWidth } from "./use-chart";

export type ColumnSeries = { key: string; label: string; cls: "s1" | "s2"; values: readonly number[] };

type Props = {
  /** One label per column (or group of columns). */
  labels: readonly string[];
  series: readonly ColumnSeries[];
  /**
   * `grouped`: the series side by side. `diverging`: the first series up, the second down from the
   * same zero line (cerezas emitidas and canjeadas; a negative day of the first hangs below).
   */
  mode?: "grouped" | "diverging";
  formatTick: (value: number) => string;
  describe: (index: number) => ReactNode;
  title: string;
  testId: string;
  height?: number;
  integer?: boolean;
};

const AXIS = 46;
const BOTTOM = 24;
const TOP = 8;

/** Columns on one axis: daily counts are discrete, and a zero day reads as a gap. */
export function ColumnChart({ labels, series, mode = "grouped", formatTick, describe, title, testId, height = 220, integer }: Props) {
  const copy = useStaffCopy().admin.state;
  const [ref, width] = useWidth<HTMLDivElement>();
  const plotW = Math.max(0, width - AXIS);
  const plotH = height - BOTTOM - TOP;
  const count = labels.length;
  const indexAt = useCallback((x: number) => bandAt(x - AXIS, count, plotW), [count, plotW]);
  const { index, handlers, hovers } = useSelection(count, indexAt);

  const signed = series.map((s, si) => s.values.map((v) => (mode === "diverging" && si === 1 ? -v : v)));
  const domain = niceDomain(signed.flat(), { count: 4, integer });
  const y = linear(domain.min, domain.max, plotH, 0);
  const layout = bands(count, plotW, count > 40 ? 0.2 : 0.3);
  const step = labelStep(count, plotW);

  return (
    <figure className="adm-chart" ref={ref}>
      {width > 0 ? (
        <svg role="img" aria-label={title} width={width} height={height} {...handlers} data-testid={testId}>
          <title>{title}</title>
          <g transform={`translate(0 ${TOP})`}>
            {domain.ticks.map((t) => (
              <g key={t}>
                <line className={t === 0 ? "zero" : "grid"} x1={AXIS} x2={width} y1={y(t)} y2={y(t)} />
                <text x={AXIS - 8} y={y(t) + 4} textAnchor="end">
                  {formatTick(t)}
                </text>
              </g>
            ))}
            <g transform={`translate(${AXIS} 0)`}>
              {layout.map((band) => {
                const parts = mode === "diverging" ? signed.map(() => ({ x: band.x, width: band.width })) : subBands(band, series.length);
                const dim = index !== null && index !== band.index;
                return (
                  <g key={band.index} className={dim ? "dim" : undefined}>
                    {series.map((s, si) => {
                      const v = signed[si]?.[band.index] ?? 0;
                      const part = parts[si] ?? parts[0]!;
                      const rect = column(v, domain, plotH);
                      const d = columnPath(part.x, rect, part.width, Math.min(4, part.width / 2));
                      return d ? <path key={s.key} className={s.cls} d={d} /> : null;
                    })}
                  </g>
                );
              })}
              {layout.map((band) =>
                band.index % step === 0 ? (
                  <text key={`l${band.index}`} x={band.center} y={plotH + 17} textAnchor="middle">
                    {labels[band.index]}
                  </text>
                ) : null,
              )}
            </g>
          </g>
        </svg>
      ) : (
        <div style={{ height }} />
      )}
      <Caption hint={hovers ? copy.hoverHint : copy.tapHint} testId={`${testId}-caption`}>
        {index !== null ? describe(index) : null}
      </Caption>
    </figure>
  );
}
