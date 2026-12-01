import type { ReactNode } from "react";

import { Press } from "../../ui/press";

export type Column<Row> = {
  key: string;
  label: string;
  /** Right-aligned, tabular. */
  num?: boolean;
  /** On a phone, the title of the card (no label before it). */
  primary?: boolean;
  /** Left out of the phone card. */
  hidePhone?: boolean;
  render: (row: Row) => ReactNode;
  /** A header that sorts. */
  sort?: { pressed: boolean; onPress: () => void; testId: string; label: string };
};

type Props<Row> = {
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** A row that opens something. Its primary cell should also hold a button for the keyboard. */
  onRowClick?: (row: Row) => void;
  rowTestId?: (row: Row) => string;
  testId: string;
  /** Cards on a phone (default true). */
  cards?: boolean;
  caption?: string;
  /** One line per row, smaller padding (wide lists). */
  dense?: boolean;
};

/** A table on a laptop, one card per row on a phone. */
export function DataTable<Row>({ columns, rows, rowKey, onRowClick, rowTestId, testId, cards = true, caption, dense }: Props<Row>) {
  return (
    <div className="adm-table-wrap">
      <table className={["adm-table", cards ? "cards" : "", dense ? "dense" : ""].filter(Boolean).join(" ")} data-testid={testId}>
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.num ? "num" : undefined} scope="col" aria-sort={c.sort?.pressed ? "descending" : undefined}>
                {c.sort ? (
                  <Press type="button" quiet className="adm-sort" aria-pressed={c.sort.pressed} aria-label={c.sort.label} onClick={c.sort.onPress} data-testid={c.sort.testId}>
                    {c.label}
                    <span aria-hidden="true">{c.sort.pressed ? "↓" : ""}</span>
                  </Press>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? "clickable" : undefined}
              onClick={
                onRowClick
                  ? (event) => {
                      if ((event.target as HTMLElement).closest("button")) return;
                      onRowClick(row);
                    }
                  : undefined
              }
              data-testid={rowTestId?.(row)}
            >
              {columns.map((c) => (
                <td key={c.key} data-label={c.label} className={[c.num ? "num" : "", c.primary ? "primary" : "", c.hidePhone ? "hide-phone" : ""].filter(Boolean).join(" ") || undefined}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A number with a small bar beside it, in a table cell. */
export function CellBar({ value, share }: { value: ReactNode; share: number }) {
  const w = Math.max(0, Math.min(1, share)) * 56;
  return (
    <span className="adm-cell-bar adm-chart">
      <span>{value}</span>
      <svg width={56} height={6} aria-hidden="true">
        <rect className="track" x={0} y={0} width={56} height={6} rx={3} />
        {w > 0 ? <rect className="s1" x={0} y={0} width={Math.max(2, w)} height={6} rx={3} /> : null}
      </svg>
    </span>
  );
}
