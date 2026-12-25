import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getDb, getSettings, num } from "@/server/db";
import { getOrderDetail, getPricingConfig, logView } from "@/server/orders";
import { requireLegacyWarehousePage } from "@/server/session";
import { Workbench } from "./Workbench";

export const metadata: Metadata = { title: "Xử lý đơn" };

export default function WorkbenchPage({ params }: PageProps<"/wh/orders/[code]">) {
  return (
    <Suspense fallback={<div className="stack"><Skeleton height={64} /><Skeleton height={320} /></div>}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requireLegacyWarehousePage();
  const { code } = await params;
  const db = await getDb();
  const order = await getOrderDetail(db, decodeURIComponent(code));
  if (!order) notFound();
  await logView(db, user, order.code, "warehouse");
  const [settings, pricing] = await Promise.all([getSettings(db), getPricingConfig(db, order.country.code)]);
  return (
    <Workbench
      key={order.code}
      order={order}
      pricing={pricing}
      thresholdVnd={num(settings, "confirm_threshold_vnd")}
      maxVideoSeconds={num(settings, "max_video_seconds")}
      minReceivePhotos={num(settings, "min_receive_photos")}
      staffName={user.name}
    />
  );
}
