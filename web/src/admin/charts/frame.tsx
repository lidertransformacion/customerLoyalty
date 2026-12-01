import { useState, type ReactNode } from "react";

import { useStaffCopy } from "../../staff/i18n/es";
import { Card, SmallButton } from "../ui/kit";

export type LegendItem = { label: string; kind: "s1" | "s2" | "muted" | "dashed" | "line" | `seq${0 | 1 | 2 | 3 | 4}` };

const SWATCH: Record<string, string> = {
  s1: "var(--roast)",
  s2: "var(--matcha)",
  muted: "#c4bcb2",
  line: "var(--roast)",
  dashed: "transparent",
  seq0: "#5a2f1b",
  seq1: "#7a4328",
  seq2: "#a86f4f",
  seq3: "#cfa385",
  seq4: "var(--line)",
};

export function Legend({ items }: { items: readonly LegendItem[] }) {
  if (items.length < 2) return null;
  return (
    <ul className="adm-legend">
      {items.map((item) => (
        <li key={item.label}>
          <span className={item.kind === "dashed" ? "adm-swatch dashed" : item.kind === "line" ? "adm-swatch line" : "adm-swatch"} style={{ background: SWATCH[item.kind] }} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export type TableData = { head: readonly string[]; rows: readonly (readonly ReactNode[])[]; num?: readonly number[] };

type Props = {
  title: string;
  sub?: ReactNode;
  testId: string;
  span?: "full" | "half" | "third" | "twoThirds";
  legend?: readonly LegendItem[];
  /** The same data as a table, behind "Ver tabla". */
  table: TableData;
  /** Extra buttons beside "Ver tabla" (downloads). */
  actions?: ReactNode;
  children: ReactNode;
};

/** A card holding one chart, its legend, and the "Ver tabla" switch. */
export function ChartCard({ title, sub, testId, span = "half", legend, table, actions, children }: Props) {
  const copy = useStaffCopy().admin.state;
  const [asTable, setAsTable] = useState(false);
  return (
    <Card
      title={title}
      sub={sub}
      span={span}
      testId={testId}
      actions={
        <>
          {actions}
          <SmallButton onClick={() => setAsTable((v) => !v)} testId={`${testId}-toggle`}>
            {asTable ? copy.showChart : copy.showTable}
          </SmallButton>
        </>
      }
    >
      {asTable ? (
        <SimpleTable table={table} testId={`${testId}-table`} />
      ) : (
        <>
          {legend ? <Legend items={legend} /> : null}
          {children}
        </>
      )}
    </Card>
  );
}

export function SimpleTable({ table, testId }: { table: TableData; testId: string }) {
  const num = new Set(table.num ?? table.head.map((_, i) => i).slice(1));
  return (
    <div className="adm-table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
      <table className="adm-table" data-testid={testId}>
        <thead>
          <tr>
            {table.head.map((h, i) => (
              <th key={i} className={num.has(i) ? "num" : undefined} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i} className={num.has(i) ? "num" : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The line under a chart: the selected value, or how to see one. */
export function Caption({ children, hint, testId }: { children: ReactNode | null; hint: string; testId: string }) {
  return (
    <figcaption className="adm-caption" aria-live="polite" data-testid={testId}>
      {children ?? hint}
    </figcaption>
  );
}
