import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CStatusBadge, dt } from "@/components/c/CBadge";
import { Alert, ButtonLink, Card, CardBody, CardHead, EmptyState, Skeleton } from "@/components/ui";
import { C_STATUS, HANDOVER_KIND, type CStatus } from "@/lib/c/labels";
import { dashboardData } from "@/server/c/pages";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { MarkRead } from "./MarkRead";

export const metadata: Metadata = { title: "Tổng quan" };

export default function OpsHome() {
  return (
    <div className="stack-lg">
      <section className="ops-hero">
        <div>
          <h1>Tổng quan gom hàng</h1>
          <p>Cảnh báo, việc chờ bạn và tình trạng đơn.</p>
        </div>
        <ButtonLink href="/ops/scan" icon="scan" size="lg" variant="accent" className="ops-hero-scan">Quét mã</ButtonLink>
      </section>
      <Suspense fallback={<Skeleton height={300} />}>
        <Board />
      </Suspense>
    </div>
  );
}

async function Board() {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const db = await getDb();
  // Everything at once: each query to the database is a round trip.
  const { notes, pending, counts, sla, held, toPick } = await dashboardData(db, user);
  const totalOrders = Object.values(counts).reduce((acc, v) => acc + (v ?? 0), 0);
  const blockedCount = counts.blocked ?? 0;
  return (
    <>
      {user.role !== "admin" && !user.agencyId && user.role !== "driver" ? <Alert tone="warning">Tài khoản chưa được gán đại lý. Liên hệ chủ hệ thống.</Alert> : null}
      <section className="ops-kpis" aria-label="Chỉ số nhanh vận hành">
        <Link href="/ops/orders" className="ops-kpi">
          <span className="ops-kpi-label">Đơn trong phạm vi</span>
          <strong className="ops-kpi-val">{totalOrders}</strong>
        </Link>
        <Link href="/ops/handovers" className={`ops-kpi${pending.length > 0 ? " is-warn" : ""}`}>
          <span className="ops-kpi-label">Bàn giao đang chờ</span>
          <strong className="ops-kpi-val">{pending.length}</strong>
        </Link>
        <Link href="/ops/orders?status=blocked" className={`ops-kpi${blockedCount > 0 ? " is-alert" : ""}`}>
          <span className="ops-kpi-label">Đơn bị chặn / lệch</span>
          <strong className="ops-kpi-val">{blockedCount}</strong>
        </Link>
        <div className={`ops-kpi${sla.length > 0 ? " is-alert" : ""}`}>
          <span className="ops-kpi-label">Cảnh báo quá SLA</span>
          <strong className="ops-kpi-val">{sla.length}</strong>
        </div>
      </section>
      <div className="grid-2">
        <Card>
          <CardHead title={`Thông báo${notes.unread ? ` (${notes.unread} mới)` : ""}`} icon="bell" as="h2" action={notes.unread ? <MarkRead /> : undefined} />
          <CardBody>
            {notes.items.length === 0 ? <EmptyState icon="bell" title="Chưa có thông báo" /> : (
              <ul className="plain-list stack-sm" data-testid="notifications">
                {notes.items.map((n) => (
                  <li key={n.id} className={n.read ? "muted" : "strong"}>
                    <span className="small">{dt(n.at)} · </span>{n.message}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHead title="Bàn giao đang chờ" icon="inbox" as="h2" />
          <CardBody>
            {pending.length === 0 ? <p className="small muted">Không có bàn giao nào chờ.</p> : (
              <ul className="plain-list stack-sm">
                {pending.map((h) => (
                  <li key={h.id}>
                    <Link href={`/ops/handovers/${h.id}`} className="strong">#{h.id} · {HANDOVER_KIND[h.kind]}</Link>
                    <span className="small muted"> · {h.items} mục · {h.toMe ? "chờ BẠN xác nhận" : "chờ bên nhận"} · {dt(h.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      {sla.length > 0 ? (
        <Card>
          <CardHead title={`Quá thời gian định mức (${sla.length})`} icon="clock" as="h2" />
          <CardBody>
            <ul className="plain-list stack-sm">
              {sla.map((s, i) => (
                <li key={i}>
                  <Link href={s.subject.startsWith("HO:") ? `/ops/handovers/${s.subject.slice(3)}` : `/ops/orders/${s.subject}`} className="strong mono">{s.subject}</Link>
                  <span className="small"> · {s.text} · từ {dt(s.since)}</span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}

      {user.role === "driver" ? (
        <Card>
          <CardHead title={`Đơn chờ lấy (${toPick.length})`} icon="truck" as="h2" />
          <CardBody>
            {toPick.length === 0 ? <p className="small muted">Chưa có đơn chờ lấy.</p> : (
              <ul className="plain-list stack-sm" data-testid="pickup-queue">
                {toPick.map((p) => (
                  <li key={p.code}>
                    <Link href={`/ops/orders/${encodeURIComponent(p.code)}`} className="strong mono">{p.code}</Link>
                    <span className="small muted"> · {p.parcels ?? "?"} kiện{p.weightKg !== null ? ` · ${p.weightKg} kg` : ""} · {p.routeName} · khách đồng ý {dt(p.acceptedAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      ) : null}

      {held.length > 0 ? (
        <Card>
          <CardHead title={`Kiện bạn đang giữ (${held.length})`} icon="package" as="h2" action={<ButtonLink href="/ops/handovers/new" size="sm" icon="arrow-right">Bàn giao về kho</ButtonLink>} />
          <CardBody><p className="small mono">{held.join(", ")}</p></CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHead title="Đơn theo trạng thái" icon="chart" as="h2" />
        <CardBody>
          {Object.keys(counts).length === 0 ? <span className="small muted">Chưa có đơn.</span> : (
            <div className="stat-tiles">
              {(Object.keys(C_STATUS) as CStatus[]).filter((s) => counts[s]).map((s) => (
                <Link key={s} href={`/ops/orders?status=${s}`} className="stat-tile">
                  <strong>{counts[s]}</strong>
                  <CStatusBadge status={s} />
                </Link>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
