import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getDb, getSettings, num } from "@/server/db";
import { getOrderDetail, logView, orderHistory, paymentMethods } from "@/server/orders";
import { requirePageUser } from "@/server/session";
import { AdminOrderDetail } from "./AdminOrderDetail";

export const metadata: Metadata = { title: "Chi tiết đơn" };

export default function AdminOrderPage({ params }: PageProps<"/admin/orders/[code]">) {
  return (
    <Suspense fallback={<div className="stack"><Skeleton height={34} width={260} /><Skeleton height={300} /></div>}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["admin"]);
  const { code } = await params;
  const db = await getDb();
  const order = await getOrderDetail(db, decodeURIComponent(code));
  if (!order) notFound();
  await logView(db, user, order.code, "admin");
  const [history, settings] = await Promise.all([orderHistory(db, order.code), getSettings(db)]);
  return (
    <AdminOrderDetail
      key={order.code}
      order={order}
      history={history}
      paymentMethods={paymentMethods()}
      maxVideoSeconds={num(settings, "max_video_seconds")}
      divisor={num(settings, "volumetric_divisor")}
      staffName={user.name}
    />
  );
}
