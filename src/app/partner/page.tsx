import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { MarkRead } from "@/app/ops/MarkRead";
import { Badge, Card, CardBody, CardHead, EmptyState, Skeleton } from "@/components/ui";
import { notifications } from "@/server/c/dashboard";
import { partnerTrips } from "@/server/c/partner";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";

export default function PartnerHome() {
  return (
    <div className="stack-lg">
      <h1>Chuyến được giao</h1>
      <Suspense fallback={<Skeleton height={200} />}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const user = await requirePageUser(["partner"]);
  const db = await getDb();
  const [trips, notifs] = await Promise.all([partnerTrips(db, user), notifications(db, user, 15)]);
  return (
    <div className="stack-lg">
      {notifs.items.length > 0 ? (
        <Card>
          <CardHead title={`Thông báo (${notifs.unread} mới)`} icon="bell" as="h2" action={notifs.unread > 0 ? <MarkRead /> : undefined} />
          <CardBody>
            <ul className="plain-list small stack-sm">
              {notifs.items.slice(0, 6).map((n) => (
                <li key={n.id} className="spread" style={{ gap: 8 }}>
                  <span>{n.read ? n.message : <strong>{n.message}</strong>}</span>
                  <span className="tiny muted">{dt(n.at)}</span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
      <Card>
        {trips.length === 0 ? <EmptyState icon="truck" title="Chưa có chuyến">Chuyến được giao cho bạn sẽ hiện ở đây.</EmptyState> : (
          <ul className="plain-list stack-sm card-pad">
            {trips.map((t) => {
              const pct = t.boxes > 0 ? Math.min(100, Math.round((t.received / t.boxes) * 100)) : 0;
              return (
                <li key={t.code} className="stack-sm">
                  <div className="spread" style={{ flexWrap: "wrap" }}>
                    <Link href={`/partner/trips/${t.code}`} className="mono strong">{t.code}</Link>
                    <span className="small">{t.routeName} · đã nhận {t.received}/{t.boxes} thùng · {dt(t.createdAt)} {t.pendingHandoverId ? <Badge tone="warning">Có bàn giao chờ nhận</Badge> : null}</span>
                  </div>
                  <div className={`progress${t.boxes > 0 && t.received >= t.boxes ? " is-done" : ""}`} aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
