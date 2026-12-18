import type { ReactNode } from "react";

export function OrderProfitUnavailable({ message }: { message?: string | undefined }) {
  return (
    <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
      {message ?? "结算服务当前不可用，暂时无法读取订单收益。"}
    </p>
  );
}

export function OrderProfitSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
        {hint ? <p className="text-[13px] text-[var(--text-muted)]">{hint}</p> : null}
      </div>
      <div className="overflow-x-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]">{children}</div>
    </section>
  );
}

export function OrderProfitTableShell({
  headers,
  rows,
  emptyText = "暂无数据。",
  rightAlignFrom,
}: {
  headers: string[];
  rows: ReactNode[][];
  emptyText?: string;
  rightAlignFrom?: number;
}) {
  if (rows.length === 0) {
    return <p className="px-4 py-5 text-sm text-stone-500">{emptyText}</p>;
  }
  return (
    <table className="w-full border-collapse text-sm">
      <thead className="bg-[var(--bg-table-head)] text-left text-[var(--text-primary)]">
        <tr>
          {headers.map((header, index) => (
            <th
              key={header}
              className={`whitespace-nowrap border-b-2 border-[var(--border-strong)] px-3.5 py-2.5 font-semibold ${rightAlignFrom !== undefined && index >= rightAlignFrom ? "text-right" : ""}`}
            >
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={rowIndex} className="border-b border-[var(--border-default)] align-top last:border-0 hover:bg-[var(--bg-row-hover)]">
            {row.map((cell, cellIndex) => (
              <td
                key={cellIndex}
                className={`whitespace-nowrap px-3.5 py-2.5 ${rightAlignFrom !== undefined && cellIndex >= rightAlignFrom ? "text-right tabular-nums" : ""}`}
              >
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
