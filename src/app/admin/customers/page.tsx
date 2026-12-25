import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, DataTable, EmptyState, Skeleton } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { listCustomers } from "@/server/admin";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { CustomerSearch } from "./CustomerSearch";

export const metadata: Metadata = { title: "Khách hàng" };

export default function CustomersPage({ searchParams }: PageProps<"/admin/customers">) {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Khách hàng</h1>
          <p>Nhận diện theo số điện thoại người gửi.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageUser(["admin"]);
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const rows = await listCustomers(await getDb(), q);
  return (
    <Card>
      <div className="filter-bar"><CustomerSearch initial={q} /></div>
      {rows.length === 0 ? (
        <EmptyState icon="users" title={q ? "Không có khách khớp" : "Chưa có khách nào"}>{q ? "Thử tìm bằng tên, số điện thoại hoặc email khác." : "Khách xuất hiện ở đây khi tạo đơn đầu tiên."}</EmptyState>
      ) : (
        <DataTable
          caption="Danh sách khách hàng"
          rows={rows}
          rowKey={(r) => r.phone}
          columns={[
            { key: "name", header: "Khách hàng", render: (r) => <><div className="strong">{r.name}</div><div className="small muted">{r.email}</div></> },
            { key: "phone", header: "Điện thoại", render: (r) => <span className="num">{r.phone}</span> },
            { key: "orders", header: "Số đơn", align: "right", render: (r) => <Link href={`/admin/orders?q=${encodeURIComponent(r.phone)}`} className="num strong">{r.orders}</Link> },
            { key: "last", header: "Đơn gần nhất", render: (r) => <span className="small muted">{formatDateTime(r.lastAt)}</span> },
          ]}
        />
      )}
    </Card>
  );
}
