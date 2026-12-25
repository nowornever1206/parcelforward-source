import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Card, EmptyState, Skeleton } from "@/components/ui";
import { incidentStageVi } from "@/lib/c/labels";
import { listIncidents } from "@/server/c/media";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { CloseIncident } from "./CloseIncident";

export const metadata: Metadata = { title: "Sự cố" };

export default function IncidentsPage() {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Sự cố đang mở</h1>
          <p>Chỉ quản lý đóng được sự cố.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin", "manager", "staff"]);
  const rows = await listIncidents(await getDb(), user, "open");
  return (
    <Card>
      {rows.length === 0 ? <EmptyState icon="check-circle" title="Không có sự cố đang mở" /> : (
        <ul className="plain-list stack card-pad">
          {rows.map((i) => {
            const [type, code] = i.subject.split(":");
            return (
              <li key={i.id} className="review stack-sm">
                <div className="spread">
                  <strong>#{i.id} {i.typeVi} · <Link href={type === "box" ? `/ops/boxes/${code}` : `/ops/orders/${code}`} className="mono">{code}</Link></strong>
                  <span className="small muted">{dt(i.openedAt)}</span>
                </div>
                <span className="small">{i.note}</span>
                <span className="small muted">Khâu: {incidentStageVi(i.stage)} · đang giữ hàng: {i.holder ?? "—"} · báo bởi {i.reporter}{i.mediaId ? <> · <a href={`/api/c-media/${i.mediaId}`} target="_blank" rel="noreferrer">xem ảnh</a></> : null}</span>
                {user.role !== "staff" ? <CloseIncident id={i.id} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
