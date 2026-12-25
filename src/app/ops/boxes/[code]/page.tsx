import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CStatusBadge, dt } from "@/components/c/CBadge";
import { Icon } from "@/components/icons/Icon";
import { Alert, Badge, Card, CardBody, CardHead, KeyValue, Skeleton } from "@/components/ui";
import { INCIDENT_TYPE } from "@/lib/c/labels";
import { boxDetail } from "@/server/c/boxes";
import { getDb, getSettings, num } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { BoxActions } from "./BoxActions";

export const metadata: Metadata = { title: "Thùng" };

const PURPOSE_VI: Record<string, string> = { seal_departure: "Niêm phong đầu đi", seal_arrival: "Niêm phong đầu đến", pack: "Video đóng thùng", incident: "Sự cố", other: "Khác" };

export default function BoxPage({ params }: PageProps<"/ops/boxes/[code]">) {
  return (
    <Suspense fallback={<Skeleton height={300} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const db = await getDb();
  const b = await boxDetail(db, user, decodeURIComponent((await params).code)).catch(() => null);
  if (!b) return <Alert tone="danger">Không tìm thấy thùng, hoặc thùng không thuộc đại lý/chuyến của bạn.</Alert>;
  const s = await getSettings(db);
  return (
    <div className="stack-lg">
      <div className="spread" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <Link href="/ops/boxes" className="small">← Thùng</Link>
          <h1 className="mono" data-testid="box-code">{b.code}</h1>
          <p className="small muted">Mã đối ngoại <span className="mono" data-testid="box-ext">{b.extCode}</span> · ĐL {b.agency.code} · {b.routeName} · đang giữ: {b.holder ?? "—"}</p>
        </div>
        <div className="stack-sm" style={{ alignItems: "flex-end" }}>
          <span data-testid="box-status"><Badge tone={b.status === "open" ? "warning" : "success"}>{b.statusVi}</Badge></span>
          <a className="btn btn-outline btn-sm" href={`/print/c/box/${b.code}`} target="_blank" rel="noreferrer"><Icon name="tag" size={18} />In tem thùng</a>
          <a className="btn btn-outline btn-sm" href={`/print/c/sheet?box=${encodeURIComponent(b.code)}`} target="_blank" rel="noreferrer"><Icon name="file" size={18} />Tờ tem A4</a>
          <a className="btn btn-outline btn-sm" href={`/print/c/show?box=${encodeURIComponent(b.code)}`} target="_blank" rel="noreferrer"><Icon name="scan" size={18} />Tem lớn để quét</a>
        </div>
      </div>

      <Card>
        <CardHead title={`Bên trong: ${b.totals.orders} đơn / ${b.totals.parcels} kiện`} icon="package" as="h2" />
        <CardBody>
          {b.items.length === 0 ? <p className="small muted">Thùng trống.</p> : (
            <div className="table-wrap">
              <table className="table" data-testid="box-items">
                <caption className="sr-only">Đơn trong thùng</caption>
                <thead><tr><th>Đơn</th><th>Trạng thái</th><th className="num">Kiện trong thùng</th><th className="num">Kiện của đơn</th><th>Người nhận</th></tr></thead>
                <tbody>
                  {b.items.map((i) => (
                    <tr key={i.order}>
                      <td><Link href={`/ops/orders/${i.order}`} className="mono strong">{i.order}</Link></td>
                      <td><CStatusBadge status={i.status} /></td>
                      <td className="num">{i.parcels}</td>
                      <td className="num">{i.orderParcels}</td>
                      <td>{i.receiver}<div className="tiny muted">{i.province}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      <BoxActions box={{ code: b.code, status: b.status, canEdit: b.canEdit, canRelease: b.canRelease, heldReason: b.heldReason, measured: Boolean(b.measure), routeDivisor: b.routeDivisor, items: b.items.map((i) => ({ order: i.order, parcels: i.parcels })) }} maxVideoSeconds={num(s, "max_video_seconds")} staffName={user.name} />

      <div className="grid-2">
        <Card>
          <CardHead title="Cân đo và niêm phong" icon="ruler" as="h2" />
          <CardBody>
            <KeyValue rows={[
              ["Cân / kích thước", b.measure ? `${b.measure.kg} kg · ${b.measure.l}×${b.measure.w}×${b.measure.h} cm` : "Chưa đo"],
              ["Cân tính cước", b.measure ? `${b.measure.billableKg} kg` : "—"],
              ["Số niêm phong", b.sealNo ?? "—"], ["Niêm phong lúc", dt(b.sealedAt)],
              ["Niêm phong đầu đến", b.arrivalSealNo ?? "—"], ["Chuyến", b.tripCode ?? "—"],
            ]} />
          </CardBody>
        </Card>
        <Card>
          <CardHead title={`Ảnh, video, sự cố`} icon="image" as="h2" />
          <CardBody>
            <ul className="plain-list small stack-sm">
              {b.media.map((m) => <li key={m.id}><a href={`/api/c-media/${m.id}`} target="_blank" rel="noreferrer">{PURPOSE_VI[m.purpose] ?? m.purpose} ({m.kind === "video" ? "video" : "ảnh"})</a> · {dt(m.at)}</li>)}
              {b.incidents.map((i) => <li key={`i${i.id}`} style={{ color: "var(--c-danger-text)" }}>Sự cố #{i.id} {INCIDENT_TYPE[i.type] ?? i.type}: {i.note} ({i.status === "open" ? "đang mở" : "đã đóng"})</li>)}
              {!b.media.length && !b.incidents.length ? <li className="muted">Chưa có.</li> : null}
            </ul>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
