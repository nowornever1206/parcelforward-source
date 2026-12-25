import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getDb } from "@/server/db";
import { listOrders } from "@/server/orders";
import { requireLegacyWarehousePage } from "@/server/session";
import { WhOrderList } from "./WhOrderList";

export const metadata: Metadata = { title: "Đơn hàng" };

export default function WarehouseOrdersPage({ searchParams }: PageProps<"/wh/orders">) {
  return (
    <Suspense fallback={<div className="stack"><Skeleton height={44} /><Skeleton height={90} /><Skeleton height={90} /></div>}>
      <Loader searchParams={searchParams} />
    </Suspense>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireLegacyWarehousePage();
  const sp = await searchParams;
  const initial = typeof sp.s === "string" ? sp.s : "all";
  const orders = await listOrders(await getDb());
  return <WhOrderList orders={orders} initial={initial} />;
}
