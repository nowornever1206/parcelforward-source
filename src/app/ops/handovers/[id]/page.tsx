import type { Metadata } from "next";
import QRCode from "qrcode";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Alert, Badge, Skeleton } from "@/components/ui";
import { HANDOVER_KIND } from "@/lib/c/labels";
import { handoverView } from "@/server/c/handover";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { ReceivePanel } from "./ReceivePanel";

export const metadata: Metadata = { title: "Bàn giao" };

export default function HandoverPage({ params }: PageProps<"/ops/handovers/[id]">) {
  return (
    <Suspense fallback={<Skeleton height={300} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const id = Number((await params).id);
  const h = await handoverView(await getDb(), user, id).catch(() => null);
  if (!h) return <Alert tone="danger">Không tìm thấy bàn giao, hoặc bạn không phải một trong hai bên.</Alert>;
  const qr = await QRCode.toString(`HO:${h.id}`, { type: "svg", margin: 1 });
  return (
    <div className="stack-lg narrow">
      <div>
        <h1>Bàn giao #{h.id}</h1>
        <p className="small muted">{HANDOVER_KIND[h.kind]}{h.tripCode ? ` · chuyến ${h.tripCode}` : ""} · bên giao: {h.from ?? "—"} · bên nhận: {h.to ?? "kho đại lý"} · {dt(h.createdAt)}</p>
        <span data-testid="handover-status"><Badge tone={h.status === "confirmed" ? "success" : h.status === "pending" ? "warning" : undefined}>{h.status === "pending" ? "Đang chờ xác nhận" : h.status === "confirmed" ? `Đã xác nhận ${dt(h.confirmedAt)}` : "Đã hủy"}</Badge></span>
      </div>
      {h.status === "pending" && !h.canReceive ? (
        <div className="card card-pad stack-sm" style={{ alignItems: "center" }}>
          <span className="small">Bên nhận quét mã này:</span>
          <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <span className="mono">HO:{h.id}</span>
        </div>
      ) : null}
      <ReceivePanel handover={h} />
    </div>
  );
}
