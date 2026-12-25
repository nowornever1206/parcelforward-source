import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { masterBagDetail } from "@/server/c/bags";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { BagActions } from "./BagActions";

export const metadata: Metadata = { title: "Chi tiết bao tổng" };

export default function BagPage({ params }: { params: Promise<{ code: string }> }) {
  return (
    <Suspense fallback={<Skeleton height={300} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const g = await masterBagDetail(await getDb(), user, decodeURIComponent((await params).code)).catch(() => null);
  if (!g) return <Alert tone="danger">Không tìm thấy bao tổng hoặc bạn không có quyền xem.</Alert>;

  return (
    <div className="stack-lg">
      <div className="spread" style={{ flexWrap: "wrap", gap: 12 }}>
        <div>
          <Link href="/ops/bags" className="small">← Bao tổng</Link>
          <h1 className="mono">{g.code}</h1>
          <p className="small muted">Mã ngoài: <strong className="mono">{g.extCode}</strong> · ĐL {g.agency.code} · {g.routeName}</p>
        </div>
        <div className="row-wrap">
          <Badge tone={g.status === "handed" ? "success" : g.status === "held" ? "danger" : "info"}>{g.statusVi}</Badge>
          {g.status === "sealed" && ["staff", "manager"].includes(user.role) ? (
            <ButtonLink href="/ops/handovers/new" icon="plus">Bàn giao bao tổng lên xe</ButtonLink>
          ) : null}
        </div>
      </div>

      <BagActions bag={{ code: g.code, canEdit: g.canEdit, boxes: g.boxes }} />

      <Card>
        <CardHead title={`Bên trong: ${g.totals.boxes} thùng / ${g.totals.orders} đơn / ${g.totals.parcels} kiện`} icon="package" as="h2" />
        <CardBody>
          {g.boxes.length === 0 ? (
            <p className="small muted">Chưa có thùng nào trong bao tổng.</p>
          ) : (
            <ul className="plain-list small stack-sm">
              {g.boxes.map((b) => (
                <li key={b.code} className="spread">
                  <Link href={`/ops/boxes/${b.code}`} className="mono strong">{b.code}</Link>
                  <span>Mã ngoài {b.extCode} · {b.orders} đơn / {b.parcels} kiện{b.sealNo ? ` · seal ${b.sealNo}` : ""}</span>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      {g.sealNo || g.media.length > 0 ? (
        <Card>
          <CardHead title="Niêm phong & Bằng chứng" icon="shield" as="h2" />
          <CardBody>
            <div className="stack-sm small">
              {g.sealNo ? <p>Số niêm phong: <strong className="mono">{g.sealNo}</strong> {g.sealedAt ? `(${dt(g.sealedAt)})` : ""}</p> : null}
              {g.media.map((m) => (
                <a key={m.id} href={`/api/c-media/${m.id}`} target="_blank" rel="noreferrer">Ảnh niêm phong ({dt(m.at)})</a>
              ))}
            </div>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
