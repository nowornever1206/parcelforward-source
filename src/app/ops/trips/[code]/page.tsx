import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { QuickIncidentReport } from "@/components/c/QuickIncidentReport";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { BOX_STATUS, HANDOVER_KIND } from "@/lib/c/labels";
import { tripManifest } from "@/server/c/trips";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { CloseTrip } from "./CloseTrip";
import { HandToEllie } from "./HandToEllie";

export const metadata: Metadata = { title: "Chuyến gom" };

export default function TripPage({ params }: PageProps<"/ops/trips/[code]">) {
  return (
    <Suspense fallback={<Skeleton height={300} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const t = await tripManifest(await getDb(), user, decodeURIComponent((await params).code)).catch(() => null);
  if (!t) return <Alert tone="danger">Không tìm thấy chuyến, hoặc bạn không còn quyền xem chuyến này.</Alert>;
  const heldBoxes = t.boxes.filter((b) => b.status === "held");
  const incidentSubjects = t.boxes.map((b) => ({
    value: `box:${b.code}`,
    label: `Thùng ${b.code} (ĐL ${b.agencyCode})`,
  }));

  return (
    <div className="stack-lg">
      <div className="spread" style={{ flexWrap: "wrap" }}>
        <div>
          <Link href="/ops/trips" className="small">← Chuyến gom</Link>
          <h1 className="mono">{t.code}</h1>
          <p className="small muted">{t.routeName} · tài xế {t.driverName}{t.partnerName ? ` · trung chuyển: ${t.partnerName}` : ""}</p>
        </div>
        <div className="row-wrap">
          {["staff", "manager"].includes(user.role) && t.status === "loading" ? <ButtonLink href="/ops/handovers/new" icon="plus">Bàn giao thùng lên xe</ButtonLink> : null}
          {(t.isDriver || user.role === "admin") && t.status === "loading" && !t.international ? <ButtonLink href="/ops/handovers/new" icon="plus">Bàn giao cho trung chuyển</ButtonLink> : null}
          {user.role === "admin" && t.status === "handed" ? <CloseTrip code={t.code} /> : null}
        </div>
      </div>

      {heldBoxes.length > 0 ? (
        <Alert tone="danger" title={`Cảnh báo đỏ: ${heldBoxes.length} thùng thiếu / lệch niêm phong đang bị giữ`}>
          <ul className="plain-list small stack-sm" style={{ marginTop: 6 }}>
            {heldBoxes.map((b) => (
              <li key={b.code}>
                <Link href={`/ops/boxes/${b.code}`} className="mono strong" style={{ color: "inherit", textDecoration: "underline" }}>{b.code}</Link>
                {" "}— Đại lý {b.agencyCode} ({b.agencyName}) · Đơn: {b.orderCodes.join(", ") || "—"}
                {b.heldReason ? ` · ${b.heldReason}` : ""}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {t.international && t.status === "loading" && (t.isDriver || user.role === "admin") && t.boxes.length && t.boxes.every((b) => b.status === "in_trip") ? (
        <HandToEllie code={t.code} firstBox={t.boxes[0].code} orders={t.orders.map((o) => o.code)} />
      ) : null}
      {t.international && t.orders.some((o) => o.ellieTracking) ? (
        <Card>
          <CardHead title="Mã vận đơn" icon="plane" as="h2" />
          <CardBody><ul className="plain-list small stack-sm mono" data-testid="ellie-trackings">{t.orders.map((o) => <li key={o.code}>{o.code} → {o.ellieTracking ?? "—"}</li>)}</ul></CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHead title="Bảng kê theo đại lý" icon="list" as="h2" />
        <CardBody>
          {t.groups.length === 0 ? <p className="small muted">Chưa có thùng nào lên xe.</p> : (
            <ul className="plain-list stack-sm" data-testid="trip-groups">
              {t.groups.map((g) => <li key={g.agencyCode} className="agency-manifest-card strong">Đại lý {g.agencyCode} ({g.agencyName}): {g.boxes} thùng / {g.orders} đơn / {g.parcels} kiện</li>)}
            </ul>
          )}
        </CardBody>
      </Card>

      <div className="grid-2">
        <Card>
          <CardHead title={`Thùng (${t.boxes.length})`} icon="box" as="h2" />
          <CardBody>
            <ul className="plain-list small stack-sm">
              {t.boxes.map((b) => (
                <li key={b.code} className="spread" style={{ gap: 8, color: b.status === "held" ? "var(--c-danger-text)" : undefined }}>
                  <span>
                    <Link href={`/ops/boxes/${b.code}`} className="mono strong">{b.code}</Link>
                    {b.bagCode ? <span className="tiny muted"> · Bao {b.bagCode}</span> : null}
                  </span>
                  <span>
                    ĐL {b.agencyCode} · {b.orders} đơn ·{" "}
                    <Badge tone={b.status === "held" ? "danger" : b.status === "handed" ? "success" : "info"}>
                      {BOX_STATUS[b.status] ?? b.status}
                    </Badge>
                  </span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
        <Card>
          <CardHead title="Bàn giao của chuyến" icon="truck" as="h2" />
          <CardBody>
            <ul className="plain-list small stack-sm">
              {t.handovers.map((h) => <li key={h.id}><Link href={`/ops/handovers/${h.id}`}>#{h.id} {HANDOVER_KIND[h.kind]}</Link> · {h.status === "pending" ? "chờ xác nhận" : h.status === "confirmed" ? "đã xác nhận" : "đã hủy"}</li>)}
              {!t.handovers.length ? <li className="muted">Chưa có.</li> : null}
            </ul>
          </CardBody>
        </Card>
      </div>

      <QuickIncidentReport subjects={incidentSubjects} title="Báo sự cố thùng trên chuyến gom" compact />
    </div>
  );
}
