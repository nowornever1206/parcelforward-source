import { SubmitBusy } from "@/components/ui/SubmitBusy";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OrderProgress } from "@/components/c/OrderProgress";
import { CStatusBadge, dt, vnd } from "@/components/c/CBadge";
import { Card, EmptyState, Skeleton } from "@/components/ui";
import { Icon } from "@/components/icons/Icon";
import { C_STATUS, type CStatus } from "@/lib/c/labels";
import { listAgencies, listRoutes, statusCounts } from "@/server/c/dashboard";
import { listOrdersPage, logListView } from "@/server/c/orders";
import { getDb } from "@/server/db";
import { orderFilter, requirePageUser } from "@/server/session";
import { NewOrder } from "./NewOrder";

export const metadata: Metadata = { title: "Đơn" };

export default function OpsOrdersPage({ searchParams }: PageProps<"/ops/orders">) {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Đơn gom</h1>
          <p>Tạo đơn, gửi link cho khách tự khai.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const sp = await searchParams;
  const status = typeof sp.status === "string" && sp.status in C_STATUS ? sp.status : "";
  // Unit 03: the search term comes from the pf_q cookie (set by /ops/search), never from the URL.
  const q = await orderFilter();
  const page = Math.max(1, Math.trunc(Number(sp.page)) || 1);
  const db = await getDb();
  const [{ rows, hasMore }, routes, agencies, counts] = await Promise.all([
    listOrdersPage(db, user, { status, search: q, page }),
    listRoutes(db),
    user.role === "admin" ? listAgencies(db) : Promise.resolve([]),
    statusCounts(db, user),
  ]);
  await logListView(db, user, "orders", { page, status: status || undefined, rows: rows.length, term: q || undefined });
  const totalCount = Object.values(counts).reduce((acc, v) => acc + (v ?? 0), 0);
  const chipHref = (st: string, pg = 1) => {
    const p = new URLSearchParams();
    if (st) p.set("status", st);
    if (pg > 1) p.set("page", String(pg));
    const qs = p.toString();
    return qs ? `/ops/orders?${qs}` : "/ops/orders";
  };
  return (
    <>
      {user.role !== "driver" ? <NewOrder routes={routes.map((r) => ({ id: r.id, name: r.name }))} agencies={agencies.map((a) => ({ id: a.id, name: `${a.code} · ${a.name}` }))} /> : null}
      <nav className="chips" aria-label="Lọc nhanh trạng thái">
        <Link href={chipHref("")} className="chip" aria-current={!status ? "page" : undefined}>
          Tất cả ({totalCount})
        </Link>
        {(Object.keys(C_STATUS) as CStatus[])
          .filter((s) => (counts[s] ?? 0) > 0 || s === status)
          .map((s) => (
            <Link
              key={s}
              href={chipHref(s)}
              className={`chip${s === "blocked" && (counts[s] ?? 0) > 0 ? " is-danger" : ""}`}
              aria-current={status === s ? "page" : undefined}
            >
              {C_STATUS[s].vi} ({counts[s] ?? 0})
            </Link>
          ))}
      </nav>
      <form className="row-wrap" role="search" action="/ops/search" method="post">
        <input type="hidden" name="list" value="1" />
        <input className="input" name="q" defaultValue={q} placeholder={user.role === "admin" ? "Mã đơn, tên, SĐT" : "Mã đơn"} aria-label="Tìm đơn" style={{ maxWidth: 280 }} />
        <select className="input" name="status" defaultValue={status} aria-label="Trạng thái" style={{ maxWidth: 240 }}>
          <option value="">Mọi trạng thái</option>
          {(Object.keys(C_STATUS) as CStatus[]).map((s) => <option key={s} value={s}>{C_STATUS[s].vi}</option>)}
        </select>
        <SubmitBusy variant="secondary" icon="filter">Lọc</SubmitBusy>
      </form>
      <Card>
        {rows.length === 0 ? <EmptyState icon="inbox" title="Chưa có đơn">{user.role === "driver" ? "Đơn cần lấy sẽ hiện ở đây." : null}</EmptyState> : (
          <>
          <ul className="c-order-cards" aria-label="Danh sách đơn gom">
            {rows.map((o) => (
              <li key={o.code}>
                <Link href={`/ops/orders/${o.code}`} className="c-order-card" data-testid={`order-card-${o.code}`}>
                  <div className="top"><span className="mono strong">{o.code}</span><CStatusBadge status={o.status} label={o.statusVi} /></div>
                  <div className="small">{o.senderName || o.senderPhone || "—"} → {o.receiverName || "—"}{o.receiverProvince ? `, ${o.receiverProvince}` : ""}</div>
                  <div className="tiny muted">{user.role === "admin" ? `ĐL ${o.agencyCode} · ` : ""}{o.parcels ?? "—"} kiện{o.codVnd ? ` · thu hộ ${vnd(o.codVnd)}` : ""} · {dt(o.updatedAt)}</div>
                  <OrderProgress status={o.status} />
                </Link>
              </li>
            ))}
          </ul>
          <div className="table-wrap orders-table">
            <table className="table">
              <caption className="sr-only">Danh sách đơn gom</caption>
              <thead><tr><th>Mã đơn</th><th>Trạng thái</th><th>Người gửi</th><th>Người nhận</th><th className="num">Kiện</th><th className="num">Thu hộ</th><th>Cập nhật</th></tr></thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.code}>
                    <td><Link href={`/ops/orders/${o.code}`} className="mono strong">{o.code}</Link>{user.role === "admin" ? <div className="tiny muted">ĐL {o.agencyCode}</div> : null}</td>
                    <td><CStatusBadge status={o.status} label={o.statusVi} /></td>
                    <td>{o.senderName || "—"}<div className="tiny muted">{o.senderPhone}</div></td>
                    <td>{o.receiverName || "—"}<div className="tiny muted">{o.receiverProvince}</div></td>
                    <td className="num">{o.parcels ?? "—"}</td>
                    <td className="num">{o.codVnd ? vnd(o.codVnd) : "—"}</td>
                    <td className="small muted">{dt(o.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
        {page > 1 || hasMore ? (
          <nav className="pagination" aria-label="Phân trang">
            <span className="small muted">Trang {page} · 50 đơn mỗi trang</span>
            <div className="page-btns">
              {page > 1 ? <Link className="page-btn" href={chipHref(status, page - 1)} aria-label="Trang trước"><Icon name="chevron-left" size={16} /></Link> : null}
              {hasMore ? <Link className="page-btn" href={chipHref(status, page + 1)} aria-label="Trang sau" data-testid="orders-next"><Icon name="chevron-right" size={16} /></Link> : null}
            </div>
          </nav>
        ) : null}
      </Card>
    </>
  );
}
