import { useCallback, type ReactNode } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { linePath, linear, niceDomain, pointAt, pointX } from "../core/chart-math";
import { Caption } from "./frame";
import { labelStep, useSelection, useWidth } from "./use-chart";

type Props = {
  labels: readonly string[];
  /** The series; a null is a gap. */
  values: readonly (number | null)[];
  /** The previous period, aligned by position, drawn dashed. */
  previous?: readonly (number | null)[] | null;
  formatTick: (value: number) => string;
  describe: (index: number) => ReactNode;
  title: string;
  testId: string;
  height?: number;
  /** Fixed domain (a ratio 0..1). */
  domain?: { min: number; max: number; ticks: number[] };
};

const AXIS = 52;
const BOTTOM = 24;
const TOP = 10;
const RIGHT = 8;

/** A line: a continuous amount whose trend matters. */
export function LineChart({ labels, values, previous, formatTick, describe, title, testId, height = 220, domain: fixed }: Props) {
  const copy = useStaffCopy().admin.state;
  const [ref, width] = useWidth<HTMLDivElement>();
  const plotW = Math.max(0, width - AXIS - RIGHT);
  const plotH = height - BOTTOM - TOP;
  const count = labels.length;
  const indexAt = useCallback((x: number) => pointAt(x - AXIS, count, plotW), [count, plotW]);
  const { index, handlers, hovers } = useSelection(count, indexAt);

  const all = [...values, ...(previous ?? [])].filter((v): v is number => v !== null);
  const domain = fixed ?? niceDomain(all, { count: 4 });
  const y = linear(domain.min, domain.max, plotH, 0);
  const pts = (series: readonly (number | null)[]) => series.map((v, i) => (v === null ? null : { x: pointX(i, count, plotW), y: y(v) }));
  const step = labelStep(count, plotW);
  const sel = index !== null ? values[index] : null;

  return (
    <figure className="adm-chart" ref={ref}>
      {width > 0 ? (
        <svg role="img" aria-label={title} width={width} height={height} {...handlers} data-testid={testId}>
          <title>{title}</title>
          <g transform={`translate(0 ${TOP})`}>
            {domain.ticks.map((t) => (
              <g key={t}>
                <line className={t === domain.min ? "zero" : "grid"} x1={AXIS} x2={width - RIGHT} y1={y(t)} y2={y(t)} />
                <text x={AXIS - 8} y={y(t) + 4} textAnchor="end">
                  {formatTick(t)}
                </text>
              </g>
            ))}
            <g transform={`translate(${AXIS} 0)`}>
              {previous ? <path className="line-prev" d={linePath(pts(previous))} /> : null}
              <path className="line1" d={linePath(pts(values))} />
              {count <= 16
                ? values.map((v, i) => (v === null ? null : <circle key={i} className="dot1" cx={pointX(i, count, plotW)} cy={y(v)} r={3.5} />))
                : null}
              {index !== null ? <line className="cursor" x1={pointX(index, count, plotW)} x2={pointX(index, count, plotW)} y1={0} y2={plotH} /> : null}
              {index !== null && sel !== null && sel !== undefined ? <circle className="dot1" cx={pointX(index, count, plotW)} cy={y(sel)} r={5} /> : null}
              {labels.map((label, i) =>
                i % step === 0 ? (
                  <text key={i} x={pointX(i, count, plotW)} y={plotH + 17} textAnchor={i === 0 && count > 1 ? "start" : "middle"}>
                    {label}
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
