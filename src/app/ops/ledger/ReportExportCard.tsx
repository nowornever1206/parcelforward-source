"use client";

import { useState } from "react";
import { Icon } from "@/components/icons/Icon";
import { Card, CardBody, CardHead } from "@/components/ui";

function addDaysIso(isoDate: string, delta: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function prevMonthRange(today: string): [string, string] {
  const [y, m] = today.split("-").map(Number);
  const firstPrev = new Date(Date.UTC(y, m - 2, 1));
  const lastPrev = new Date(Date.UTC(y, m - 1, 0));
  return [firstPrev.toISOString().slice(0, 10), lastPrev.toISOString().slice(0, 10)];
}

export function ReportExportCard({ today, monthStart }: { today: string; monthStart: string }) {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [prevStart, prevEnd] = prevMonthRange(today);

  const href = (format: "csv" | "xlsx" | "zip") =>
    `/api/c-report?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&format=${format}`;

  return (
    <Card>
      <CardHead title="Báo cáo định kỳ (Ngày / Tuần / Tháng · Excel & Gói PDF)" icon="chart" as="h2" />
      <CardBody>
        <div className="stack">
          <div className="row-wrap" style={{ gap: 8 }}>
            <button type="button" className="btn btn-outline" onClick={() => { setFrom(today); setTo(today); }}>
              <Icon name="calendar" size={18} />
              Hôm nay (Ngày)
            </button>
            <button type="button" className="btn btn-outline" onClick={() => { setFrom(addDaysIso(today, -6)); setTo(today); }}>
              <Icon name="calendar" size={18} />
              7 ngày (Tuần)
            </button>
            <button type="button" className="btn btn-outline" onClick={() => { setFrom(monthStart); setTo(today); }}>
              <Icon name="calendar" size={18} />
              Tháng này
            </button>
            <button type="button" className="btn btn-outline" onClick={() => { setFrom(prevStart); setTo(prevEnd); }}>
              <Icon name="calendar" size={18} />
              Tháng trước
            </button>
          </div>

          <div className="row-wrap" style={{ alignItems: "flex-end", gap: 10 }}>
            <label className="stack-sm small">
              Từ ngày
              <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="stack-sm small">
              Đến ngày
              <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <a className="btn btn-primary" href={href("xlsx")}>
              <Icon name="download" size={18} />
              Xuất Excel (.xlsx)
            </a>
            <a className="btn btn-secondary" href={href("zip")}>
              <Icon name="download" size={18} />
              Tải ZIP (Excel + PDF từng đơn)
            </a>
            <a className="btn btn-outline" href={href("csv")}>
              <Icon name="download" size={18} />
              Tải CSV nhanh
            </a>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
