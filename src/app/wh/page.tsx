import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Icon } from "@/components/icons/Icon";
import { ButtonLink, Card, CardBody, CardHead, EmptyState, Skeleton, StatusBadge } from "@/components/ui";
import { getDb } from "@/server/db";
import { WH_QUEUES } from "@/lib/whQueues";
import { listOrders } from "@/server/orders";
import { requireLegacyWarehousePage } from "@/server/session";
import { WhSearch } from "./WhSearch";

export const metadata: Metadata = { title: "Tổng quan" };

export default function WarehouseHome() {
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Tổng quan kho</h1>
          <p>Việc cần làm hôm nay.</p>
        </div>
      </div>

      <div className="wh-actions">
        <ButtonLink href="/wh/scan" size="lg" icon="scan" className="scan-btn">Quét mã QR</ButtonLink>
        <ButtonLink href="/wh/pack" size="lg" icon="video" variant="outline">Bàn đóng gói</ButtonLink>
        <WhSearch />
      </div>

      <Suspense fallback={<Skeleton height={200} />}>
        <Queues />
      </Suspense>
    </div>
  );
}

async function Queues() {
  await requireLegacyWarehousePage();
  const orders = await listOrders(await getDb());
  const resume = orders.filter((o) => o.stage === "inspecting" || o.stage === "received").slice(0, 5);
  return (
    <>
      <div className="queue-grid">
        {WH_QUEUES.map((q) => (
          <Link key={q.key} href={`/wh/orders?s=${q.key}`} className={`queue-card st-${q.tone}`}>
            <span className="queue-icon"><Icon name={q.icon} size={24} /></span>
            <span className="queue-count num">{orders.filter(q.test).length}</span>
            <span className="queue-title">{q.title}</span>
          </Link>
        ))}
      </div>

      <Card>
        <CardHead title="Tiếp tục xử lý" as="h2" />
        <CardBody>
          {resume.length === 0 ? (
            <EmptyState icon="inbox" title="Không có đơn đang xử lý">Quét QR trên kiện vừa đến để bắt đầu.</EmptyState>
          ) : (
            <div className="stack-sm">
              {resume.map((o) => (
                <Link key={o.code} href={`/wh/orders/${o.code}`} className="resume">
                  <div className="grow">
                    <div className="strong mono">{o.code}</div>
                    <div className="small muted">{o.senderName} · {o.countryVi} · {o.parcelCount} kiện</div>
                  </div>
                  <StatusBadge label={o.label} />
                  <Icon name="chevron-right" size={20} />
                </Link>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
