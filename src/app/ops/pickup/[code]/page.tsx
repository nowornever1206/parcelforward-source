import type { Metadata } from "next";
import { Suspense } from "react";
import { Alert, Skeleton } from "@/components/ui";
import { orderDetail } from "@/server/c/orders";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { PickupForm } from "./PickupForm";

export const metadata: Metadata = { title: "Nhận hàng từ khách" };

export default function PickupPage({ params }: PageProps<"/ops/pickup/[code]">) {
  return (
    <Suspense fallback={<Skeleton height={300} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["driver", "admin", "manager", "staff"]);
  const code = decodeURIComponent((await params).code);
  const o = await orderDetail(await getDb(), user, code).catch(() => null);
  if (!o) return <Alert tone="danger">Không tìm thấy đơn, hoặc đơn không thuộc đại lý của bạn.</Alert>;
  if (o.status !== "declared") return <Alert tone="info">Đơn {o.code} không ở bước chờ gom ({o.statusVi}).</Alert>;
  // Plan 09: nothing leaves the customer before the quote is accepted; drop-off is taken at the agency counter.
  if (!o.quote?.confirmedAt) return <Alert tone="warning" title="Chưa nhận hàng được">{o.quote ? "Khách chưa xác nhận báo giá." : "Đơn chưa được báo giá."}</Alert>;
  const dropoff = o.sendMode === "dropoff";
  if (dropoff && !["staff", "manager"].includes(user.role)) return <Alert tone="info">Khách chọn tự mang hàng tới đại lý: nhân viên kho nhận tại quầy.</Alert>;
  if (!dropoff && user.role !== "driver") return <Alert tone="info">Khách chọn tài xế tới lấy: chỉ tài xế gom nhận đơn này.</Alert>;
  return (
    <div className="stack-lg narrow">
      <div>
        <h1>{dropoff ? "Nhận hàng tại quầy (khách tự mang tới)" : "Nhận hàng từ khách"}</h1>
        <p className="small muted">Đơn <span className="mono">{o.code}</span>{o.sender ? ` · ${o.sender.name} · ${o.sender.address}` : null}</p>
      </div>
      <PickupForm code={o.code} parcels={o.parcels.map((p) => p.code)} after={dropoff ? `/ops/orders/${o.code}` : "/ops"} />
    </div>
  );
}
