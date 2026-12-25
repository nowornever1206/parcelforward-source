import type { ReactNode } from "react";
import { Icon } from "@/components/icons/Icon";

export type Column<T> = {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: "left" | "right";
};

// On wide screens: a table. On phones (under 720px): a list of cards, so nothing is squeezed.
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  mobileCard,
  caption,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  mobileCard?: (row: T) => ReactNode;
  caption: string;
}) {
  return (
    <div className={`table-wrap ${mobileCard ? "is-responsive" : ""}`}>
      <table className="table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.align === "right" ? "cell-right" : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c) => (
                <td key={c.key} className={c.align === "right" ? "cell-right" : undefined}>
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {mobileCard ? (
        <div className="table-card-list">
          {rows.map((row) => (
            <div key={rowKey(row)} className="row-card">
              {mobileCard(row)}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function Pagination({
  page,
  pageCount,
  total,
  pageSize,
  onPage,
}: {
  page: number;
  pageCount: number;
  total: number;
  pageSize: number;
  onPage: (p: number) => void;
}) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const pages = Array.from({ length: pageCount }, (_, i) => i + 1);
  return (
    <nav className="pagination" aria-label="Phân trang">
      <span className="small muted num">
        {from}–{to} / {total}
      </span>
      <div className="page-btns">
        <button type="button" className="page-btn" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Trang trước">
          <Icon name="chevron-left" size={16} />
        </button>
        {pages.map((p) => (
          <button key={p} type="button" className="page-btn" aria-current={p === page ? "page" : undefined} onClick={() => onPage(p)}>
            {p}
          </button>
        ))}
        <button type="button" className="page-btn" disabled={page >= pageCount} onClick={() => onPage(page + 1)} aria-label="Trang sau">
          <Icon name="chevron-right" size={16} />
        </button>
      </div>
    </nav>
  );
}
