import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { getDb } from "@/server/db";
import { listOrders } from "@/server/orders";
import { requirePageUser } from "@/server/session";
import { OrdersTable } from "./OrdersTable";

export const metadata: Metadata = { title: "Đơn hàng" };

export default function AdminOrdersPage({ searchParams }: PageProps<"/admin/orders">) {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Đơn hàng</h1>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={360} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser(["admin"]);
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const orders = await listOrders(await getDb());
  return <OrdersTable key={q} orders={orders} initialQuery={q} />;
}
