import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { BarChart, LineChart, Legend } from "@/components/charts/Charts";
import { Icon } from "@/components/icons/Icon";
import { Alert, Card, CardBody, CardHead, EmptyState, Skeleton, StatCard, StatusBadge } from "@/components/ui";
import { formatDateTime, formatInt } from "@/lib/format";
import { ORDER_LABELS, STATUS_META } from "@/lib/status";
import { dashboard } from "@/server/admin";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: "Tổng quan" };

export default function AdminDashboard() {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Tổng quan</h1>
        </div>
      </div>
      <Suspense fallback={<div className="stack"><Skeleton height={110} /><Skeleton height={300} /></div>}>
        <Dashboard />
      </Suspense>
    </div>
  );
}

async function Dashboard() {
  await requirePageUser(["admin"]);
  const d = await dashboard(await getDb());
  const labels = ORDER_LABELS.filter((l) => l !== "problem");

  return (
    <>
      {d.pricingIsSample ? (
        <Alert tone="warning" title="Bảng giá đang là giá mẫu">
          Nhập giá thật ở <Link href="/admin/pricing">Giá cước &amp; danh mục</Link>.
        </Alert>
      ) : null}

      <div className="grid-4">
        <StatCard label="Tổng đơn" value={formatInt(d.total)} icon="package" />
        <StatCard label="Đã gửi đi" value={formatInt(d.dispatched)} icon="plane" tone="success" />
        <StatCard label="Đang xử lý" value={formatInt(d.inProcess)} icon="clock" tone="warning" />
        <StatCard label="Có vấn đề" value={formatInt(d.problems)} icon="alert" tone="danger" />
      </div>

      <div className="dash-grid">
        <Card className="dash-chart">
          <CardHead title="Đơn mới 14 ngày qua" icon="chart" action={<Legend items={[{ name: "Số đơn tạo", color: "#00716f" }]} />} />
          <CardBody>
            <LineChart title="Số đơn tạo theo ngày, 14 ngày gần nhất" xLabels={d.trend.map((t) => t.label)} series={[{ name: "Số đơn tạo", color: "#00716f", values: d.trend.map((t) => t.value) }]} />
          </CardBody>
        </Card>

        <Card className="dash-attn">
          <CardHead title="Cần chú ý" icon="alert" action={<span className={`badge ${d.attention.length ? "is-danger" : ""}`}>{d.attention.length}</span>} />
          <CardBody>
            {d.attention.length === 0 ? (
              <EmptyState icon="check-circle" title="Không có gì cần xử lý gấp">Đơn có sự cố hoặc chờ quá lâu sẽ hiện ở đây.</EmptyState>
            ) : (
              <ul className="attn-list">
                {d.attention.slice(0, 8).map((a, i) => (
                  <li key={`${a.code}-${i}`}>
                    <Link href={`/admin/orders/${a.code}`} className="attn-item">
                      <span className={`attn-icon is-${a.tone}`}><Icon name="alert" size={18} /></span>
                      <span className="grow">
                        <span className="strong mono">{a.code}</span>
                        <span className="small muted" style={{ display: "block" }}>{a.text}</span>
                      </span>
                      <StatusBadge label={a.label} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      <div className="dash-grid">
        <Card>
          <CardHead title="Đơn theo trạng thái" icon="list" />
          <CardBody>
            <BarChart
              title="Số đơn hiện có theo trạng thái"
              groups={labels.map((l) => STATUS_META[l].vi)}
              series={[{ name: "Số đơn", color: "#00716f", values: labels.map((l) => d.byLabel[l] ?? 0) }]}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHead title="Đơn gần đây" icon="clock" action={<Link href="/admin/orders" className="small">Xem tất cả</Link>} />
          <CardBody className="recent-body">
            {d.recent.length === 0 ? (
              <EmptyState icon="inbox" title="Chưa có đơn nào">Đơn khách tạo trên trang chủ sẽ hiện ở đây.</EmptyState>
            ) : (
              <ul className="recent-list">
                {d.recent.map((o) => (
                  <li key={o.code}>
                    <Link href={`/admin/orders/${o.code}`} className="recent-item">
                      <span className="avatar is-light" aria-hidden="true">{(o.senderName.trim().split(" ").slice(-1)[0] || "?")[0]}</span>
                      <span className="grow">
                        <span className="strong mono">{o.code}</span>
                        <span className="small muted" style={{ display: "block" }}>{o.senderName} · {formatDateTime(o.updatedAt)}</span>
                      </span>
                      <StatusBadge label={o.label} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
