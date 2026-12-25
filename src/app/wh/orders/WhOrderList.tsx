"use client";

import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/icons/Icon";
import { EmptyState, SearchField, StatusBadge } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { WH_QUEUES } from "@/lib/whQueues";
import type { OrderRow } from "@/server/orders";

const FILTERS = [{ key: "all", title: "Tất cả", test: () => true }, ...WH_QUEUES];

export function WhOrderList({ orders, initial }: { orders: OrderRow[]; initial: string }) {
  const [filter, setFilter] = useState(FILTERS.some((f) => f.key === initial) ? initial : "all");
  const [q, setQ] = useState("");

  const f = FILTERS.find((x) => x.key === filter) ?? FILTERS[0];
  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/\D/g, "");
  const rows = orders.filter((o) => {
    if (!f.test(o)) return false;
    if (!needle) return true;
    return o.code.toLowerCase().includes(needle) || o.senderName.toLowerCase().includes(needle) || (digits.length >= 3 && o.senderPhone.replace(/\D/g, "").includes(digits));
  });

  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Đơn hàng</h1>
          <p>{rows.length} đơn</p>
        </div>
      </div>

      <SearchField label="Tìm đơn" placeholder="Mã đơn, tên khách, số điện thoại" value={q} onChange={(e) => setQ(e.target.value)} />

      <div className="chips" role="tablist" aria-label="Lọc theo trạng thái">
        {FILTERS.map((x) => (
          <button key={x.key} type="button" role="tab" aria-selected={filter === x.key} className="chip" onClick={() => setFilter(x.key)}>
            {x.title}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <EmptyState icon="inbox" title="Không có đơn nào">Không có đơn khớp bộ lọc này.</EmptyState>
      ) : (
        <ul className="order-cards">
          {rows.map((o) => (
            <li key={o.code}>
              <Link href={`/wh/orders/${o.code}`} className="order-card">
                <div className="spread">
                  <strong className="mono">{o.code}</strong>
                  <span className="row-wrap">
                    <StatusBadge label={o.label} />
                    {o.hasProblem ? <StatusBadge label="problem" /> : null}
                  </span>
                </div>
                <div className="small">{o.senderName} · {o.countryVi}</div>
                <div className="spread small muted">
                  <span>{o.parcelCount} kiện · {formatDateTime(o.updatedAt)}</span>
                  <Icon name="chevron-right" size={20} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
