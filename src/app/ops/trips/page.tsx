import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Badge, Card, EmptyState, Skeleton } from "@/components/ui";
import { listRoutes } from "@/server/c/dashboard";
import { listTrips, tripOptions } from "@/server/c/trips";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { NewTrip } from "./NewTrip";

export const metadata: Metadata = { title: "Chuyến gom" };
const TRIP_VI: Record<string, string> = { loading: "Đang gom", handed: "Đã giao trung chuyển", closed: "Đã đóng" };

export default function TripsPage() {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Chuyến gom</h1>
          <p>Xe gom nhận thùng ở đại lý, giao trung chuyển.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const db = await getDb();
  const trips = await listTrips(db, user);
  const opts = user.role === "admin" ? { ...(await tripOptions(db, user)), routes: (await listRoutes(db)).map((r) => ({ id: r.id, name: r.name, international: r.international })) } : null;
  return (
    <>
      {opts ? <NewTrip {...opts} /> : null}
      <Card>
        {trips.length === 0 ? <EmptyState icon="truck" title="Chưa có chuyến">{user.role === "admin" ? null : "Chủ hệ thống tạo chuyến."}</EmptyState> : (
          <ul className="plain-list stack-sm card-pad">
            {trips.map((t) => (
              <li key={t.code} className="spread">
                <Link href={`/ops/trips/${t.code}`} className="mono strong">{t.code}</Link>
                <span className="small">{t.routeName} · tài xế {t.driverName}{t.partnerName ? ` · ${t.partnerName}` : ""} · {t.boxes} thùng · {dt(t.createdAt)} <Badge tone={t.status === "loading" ? "warning" : "success"}>{TRIP_VI[t.status] ?? t.status}</Badge></span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
