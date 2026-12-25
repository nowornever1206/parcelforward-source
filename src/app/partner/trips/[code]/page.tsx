import Link from "next/link";
import { Suspense } from "react";
import { vnd } from "@/components/c/CBadge";
import { QuickIncidentReport } from "@/components/c/QuickIncidentReport";
import { Alert, Badge, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { ReceivePanel } from "@/app/ops/handovers/[id]/ReceivePanel";
import { handoverView } from "@/server/c/handover";
import { partnerTrip } from "@/server/c/partner";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { DeliverForm } from "./DeliverForm";

const SHIP_VI: Record<string, string> = { handed: "Chờ giao", delivered: "Đã giao", refused: "Từ chối nhận" };

export default function PartnerTripPage({ params }: PageProps<"/partner/trips/[code]">) {
  return (
    <Suspense fallback={<Skeleton height={300} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["partner"]);
  const db = await getDb();
  const code = decodeURIComponent((await params).code);
  const t = await partnerTrip(db, user, code).catch(() => null);
  if (!t) return <Alert tone="danger">Không tìm thấy chuyến.</Alert>;
  const pendingId = t.pendingHandoverId;
  const pending = pendingId ? await handoverView(db, user, pendingId) : null;
  return (
    <div className="stack-lg">
      <div>
        <Link href="/partner" className="small">← Chuyến được giao</Link>
        <h1 className="mono">{t.code}</h1>
        <p className="small muted">{t.routeName}</p>
      </div>

      {pending ? (
        <Card>
          <CardHead title={`Nhận bàn giao #${pending.id}`} icon="inbox" as="h2" />
          <CardBody><ReceivePanel handover={pending} partner /></CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHead title={`Thùng (${t.boxes.length})`} icon="box" as="h2" />
        <CardBody>
          <ul className="plain-list small stack-sm" data-testid="partner-boxes">
            {t.boxes.map((b) => (
              <li key={b.extCode} className="stack-sm">
                <div className="spread"><span className="mono">{b.extCode}</span><span>{b.held ? <Badge tone="danger">Bị giữ: lệch niêm phong</Badge> : b.received ? <Badge tone="success">Đã nhận{b.arrivalSealNo ? ` · seal ${b.arrivalSealNo}` : ""}</Badge> : <Badge>Chưa nhận</Badge>}</span></div>
                {b.held ? <span className="small" data-testid="box-held-guide">Không mở, không giao, để riêng. Chờ chủ hệ thống báo lại.</span> : null}
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>

      <Card>
        <CardHead title={`Danh sách giao (${t.shipments.length})`} icon="truck" as="h2" />
        <CardBody>
          {t.shipments.length === 0 ? <p className="small muted">Nhận thùng xong sẽ hiện ở đây.</p> : (
            <ul className="plain-list stack" data-testid="partner-shipments">
              {t.shipments.map((s) => (
                <li key={s.ref} className="review stack-sm">
                  <div className="spread"><strong className="mono">{s.ref}</strong><Badge tone={s.status === "delivered" ? "success" : s.status === "refused" ? "danger" : "warning"}>{SHIP_VI[s.status] ?? s.status}</Badge></div>
                  {s.receiverName !== null ? (
                    <span><strong>{s.receiverName}</strong> · {s.receiverPhone}</span>
                  ) : <span className="small muted" data-testid="receiver-hidden">Đã giao — thông tin người nhận đã ẩn</span>}
                  <span className="small">{s.address !== null ? `${s.address}, ${s.province} · ` : ""}{s.deliveryMode === "depot" ? "nhận tại bãi" : "giao tận nơi"} · {s.parcels} kiện · thùng {s.boxes.join(", ")}</span>
                  <span className="small">Cước: {s.payer === "receiver" ? (s.freightVnd > 0 ? <>người nhận trả <strong>{vnd(s.freightVnd)}</strong>{s.freightCollectedVnd ? ` (đã thu ${vnd(s.freightCollectedVnd)})` : ""}</> : "người nhận trả") : "đã trả"} · Thu hộ: <strong>{s.codVnd ? vnd(s.codVnd) : "không"}</strong>{s.collectedVnd !== null ? ` · đã thu ${vnd(s.collectedVnd)}` : ""}</span>
                  {s.status === "refused" ? <span className="small" data-testid="refused-guide">Giữ nguyên hàng, không giao lại. Đại lý gửi sẽ tới lấy.</span> : null}
                  {s.status === "handed" ? <DeliverForm order={s.ref} codVnd={s.codVnd} freightVnd={s.freightVnd} /> : null}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      <QuickIncidentReport
        subjects={[
          ...t.boxes.map((b) => ({ value: `box:${b.extCode}`, label: `Thùng ${b.extCode}` })),
          ...t.shipments.map((s) => ({ value: `order:${s.ref}`, label: `Đơn ${s.ref}` })),
        ]}
        title="Báo sự cố thùng / đơn hàng (ảnh bắt buộc)"
        compact
      />
    </div>
  );
}
