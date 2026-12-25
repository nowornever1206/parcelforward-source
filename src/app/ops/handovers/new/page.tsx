import type { Metadata } from "next";
import { Suspense } from "react";
import { Alert, Skeleton } from "@/components/ui";
import { listMasterBags } from "@/server/c/bags";
import { listBoxes } from "@/server/c/boxes";
import { parcelsHeldBy, parcelsInPendingHandover } from "@/server/c/handover";
import { listTrips } from "@/server/c/trips";
import { asActor, getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { NewHandover } from "./NewHandover";

export const metadata: Metadata = { title: "Tạo bàn giao" };

export default function NewHandoverPage() {
  return (
    <div className="stack-lg narrow">
      <h1>Tạo bàn giao</h1>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const db = asActor(await getDb(), user);
  if (user.role === "driver" || user.role === "admin") {
    const held = user.role === "driver" && user.agencyId ? await parcelsHeldBy(db, user) : [];
    const pending = user.role === "driver" && user.agencyId ? await parcelsInPendingHandover(db, user) : {};
    const trips = (await listTrips(db, user)).filter((t) => t.status === "loading");
    const tripBoxes: Record<string, string[]> = {};
    // SWE optimization (EGM #12): 1 batch query for all loading domestic trip boxes instead of N tripManifest calls.
    const loadingCodes = trips.map((t) => t.code);
    if (loadingCodes.length) {
      const dom = (await db.query<{ code: string }>(
        "select t.code from c_trips t join routes r on r.id = t.route_id where t.code = any($1::text[]) and r.kind <> 'international'",
        [loadingCodes],
      )).rows.map((r) => r.code);
      if (dom.length) {
        for (const tc of dom) tripBoxes[tc] = [];
        const rows = (await db.query<{ trip_code: string; code: string }>(
          "select trip_code, code from c_boxes where trip_code = any($1::text[]) and status = 'in_trip' order by code",
          [dom],
        )).rows;
        for (const r of rows) {
          (tripBoxes[r.trip_code] ??= []).push(r.code);
        }
      }
    }
    return (
      <NewHandover
        mode={user.role === "admin" ? "admin" : "driver"}
        heldParcels={held}
        pendingParcels={pending}
        trips={trips.map((t) => ({ code: t.code, label: `${t.code} · ${t.routeName}`, routeId: t.routeId }))}
        tripBoxes={tripBoxes}
        sealedBoxes={[]}
        sealedBags={[]}
      />
    );
  }
  if (!user.agencyId) return <Alert tone="warning">Tài khoản chưa được gán đại lý.</Alert>;
  const [trips, sealed, bags] = await Promise.all([
    listTrips(db, user),
    listBoxes(db, user, { status: "sealed" }),
    listMasterBags(db, user),
  ]);
  const activeBagCodes = new Set(bags.filter((g) => g.status === "open" || g.status === "sealed").map((g) => g.code));
  return (
    <NewHandover
      mode="agency"
      heldParcels={[]}
      trips={trips.map((t) => ({ code: t.code, label: `${t.code} · ${t.routeName} · tài xế ${t.driverName}`, routeId: t.routeId }))}
      tripBoxes={{}}
      sealedBoxes={sealed.filter((b) => !b.bagCode || !activeBagCodes.has(b.bagCode)).map((b) => ({ code: b.code, label: `${b.code} · ${b.orders} đơn / ${b.parcels} kiện · ${b.routeName}`, routeId: b.routeId }))}
      sealedBags={bags.filter((g) => g.status === "sealed").map((g) => ({ code: g.code, label: `Bao tổng ${g.code} (${g.boxes} thùng · seal ${g.sealNo ?? ""}) · ${g.routeName}`, routeId: g.routeId }))}
    />
  );
}
