"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Button, Card, Checkbox, DataTable, EmptyState, Pagination, SearchField, Select, StatusBadge } from "@/components/ui";
import type { Column } from "@/components/ui";
import { formatDateTime, formatVnd } from "@/lib/format";
import type { OrderRow } from "@/server/orders";
import { ORDER_LABELS, STATUS_META, type OrderLabel } from "@/lib/status";

const PAGE_SIZE = 8;

export function OrdersTable({ orders, initialQuery = "" }: { orders: OrderRow[]; initialQuery?: string }) {
  const [q, setQ] = useState(initialQuery);
  const [status, setStatus] = useState<OrderLabel | "">("");
  const [problemOnly, setProblemOnly] = useState(false);
  const [country, setCountry] = useState("");
  const [page, setPage] = useState(1);

  const countries = useMemo(() => Array.from(new Set(orders.map((o) => o.countryVi))).sort(), [orders]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return orders.filter((o) => {
      if (status === "problem" ? !o.hasProblem : status && o.label !== status) return false;
      if (problemOnly && !o.hasProblem) return false;
      if (country && o.countryVi !== country) return false;
      if (!needle) return true;
      const digits = needle.replace(/D/g, "");
      return o.code.toLowerCase().includes(needle) || o.senderName.toLowerCase().includes(needle) || (digits.length >= 3 && o.senderPhone.replace(/D/g, "").includes(digits));
    });
  }, [orders, q, status, country, problemOnly]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const rows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const columns: Column<OrderRow>[] = [
    { key: "code", header: "Mã đơn", render: (o) => <Link href={`/admin/orders/${o.code}`} className="mono strong">{o.code}</Link> },
    { key: "customer", header: "Khách hàng", render: (o) => (<><div className="strong">{o.senderName}</div><div className="small muted">{o.senderPhone}</div></>) },
    { key: "country", header: "Nước", render: (o) => o.countryVi },
    { key: "status", header: "Trạng thái", render: (o) => <span className="row-wrap"><StatusBadge label={o.label} />{o.hasProblem ? <StatusBadge label="problem" /> : null}</span> },
    { key: "price", header: "Giá", align: "right", render: (o) => <span className="num">{o.priceVnd === null ? "—" : formatVnd(o.priceVnd)}</span> },
    { key: "updated", header: "Cập nhật", render: (o) => <span className="small muted">{formatDateTime(o.updatedAt)}</span> },
  ];

  function reset() {
    setQ("");
    setStatus("");
    setCountry("");
    setProblemOnly(false);
    setPage(1);
  }

  return (
    <Card>
      <div className="filter-bar">
        <SearchField
          label="Tìm đơn"
          placeholder="Mã đơn, tên khách, số điện thoại…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select label="Trạng thái" value={status} onChange={(e) => { setStatus(e.target.value as OrderLabel | ""); setPage(1); }}>
          <option value="">Tất cả trạng thái</option>
          {ORDER_LABELS.map((l) => <option key={l} value={l}>{STATUS_META[l].vi}</option>)}
        </Select>
        <Select label="Nước" value={country} onChange={(e) => { setCountry(e.target.value); setPage(1); }}>
          <option value="">Tất cả nước</option>
          {countries.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <Checkbox checked={problemOnly} onChange={(e) => { setProblemOnly(e.target.checked); setPage(1); }}>Chỉ đơn có sự cố</Checkbox>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon="search" title="Không có đơn khớp bộ lọc" action={<Button variant="outline" icon="filter" onClick={reset}>Xóa bộ lọc</Button>}>
          Thử bỏ bớt điều kiện hoặc tìm bằng mã đơn.
        </EmptyState>
      ) : (
        <>
          <DataTable
            caption="Danh sách đơn hàng"
            columns={columns}
            rows={rows}
            rowKey={(o) => o.code}
            mobileCard={(o) => (
              <>
                <div className="spread">
                  <Link href={`/admin/orders/${o.code}`} className="mono strong">{o.code}</Link>
                  <StatusBadge label={o.label} />
                </div>
                <div>{o.senderName} <span className="muted small">· {o.countryVi}</span></div>
                <div className="spread small muted">
                  <span>{formatDateTime(o.updatedAt)}</span>
                  <span className="num strong" style={{ color: "var(--c-text)" }}>{o.priceVnd === null ? "—" : formatVnd(o.priceVnd)}</span>
                </div>
              </>
            )}
          />
          <Pagination page={safePage} pageCount={pageCount} total={filtered.length} pageSize={PAGE_SIZE} onPage={setPage} />
        </>
      )}
    </Card>
  );
}
