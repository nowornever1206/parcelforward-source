import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { ButtonLink, Card, CardBody, CardHead, EmptyState, Skeleton } from "@/components/ui";
import { HANDOVER_KIND } from "@/lib/c/labels";
import { myPendingHandovers } from "@/server/c/handover";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: "Bàn giao" };

export default function HandoversPage() {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Bàn giao</h1>
          <p>Bên giao tạo phiếu, bên nhận quét xác nhận.</p>
        </div>
        <ButtonLink href="/ops/handovers/new" icon="plus">Tạo bàn giao</ButtonLink>
      </div>
      <Suspense fallback={<Skeleton height={200} />}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const rows = await myPendingHandovers(await getDb(), user);
  return (
    <Card>
      <CardHead title="Đang chờ xác nhận" icon="clock" as="h2" />
      <CardBody>
        {rows.length === 0 ? <EmptyState icon="inbox" title="Không có bàn giao chờ" /> : (
          <ul className="plain-list stack-sm">
            {rows.map((h) => (
              <li key={h.id} className="spread">
                <Link href={`/ops/handovers/${h.id}`} className="strong">#{h.id} · {HANDOVER_KIND[h.kind]}{h.tripCode ? ` · ${h.tripCode}` : ""}</Link>
                <span className="small muted">{h.items} mục · {h.toMe ? "chờ BẠN xác nhận" : "chờ bên nhận"} · {dt(h.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
