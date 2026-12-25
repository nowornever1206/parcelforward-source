"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { cCreateTrip } from "@/app/actions/c";
import { Alert, Button, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

type O = { id: number; name: string };

export function NewTrip({ routes, drivers, partners }: { routes: (O & { international?: boolean })[]; drivers: O[]; partners: O[] }) {
  const router = useRouter();
  const { busy, error, run } = useServerAction();
  const [f, setF] = useState({ routeId: String(routes[0]?.id ?? ""), driverId: String(drivers[0]?.id ?? ""), partnerId: String(partners[0]?.id ?? "") });
  const intl = routes.find((r) => String(r.id) === f.routeId)?.international ?? false;
  return (
    <div className="card card-pad stack">
      <h2>Tạo chuyến gom</h2>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <div className="grid-4 parcel-grid">
        <Select label="Tuyến" value={f.routeId} onChange={(e) => setF({ ...f, routeId: e.target.value })}>{routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
        <Select label="Tài xế xe gom" value={f.driverId} onChange={(e) => setF({ ...f, driverId: e.target.value })}>{drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
        {intl ? <p className="small muted" style={{ alignSelf: "end" }}>Quốc tế: giao thẳng cho hãng.</p> : (
          <Select label="Đơn vị trung chuyển" value={f.partnerId} onChange={(e) => setF({ ...f, partnerId: e.target.value })}>{partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        )}
      </div>
      <div><Button icon="plus" loading={busy} onClick={() => run(() => cCreateTrip({ routeId: Number(f.routeId), driverId: Number(f.driverId), partnerId: intl ? null : Number(f.partnerId) }), (d) => router.push(`/ops/trips/${d.code}`))}>Tạo chuyến</Button></div>
    </div>
  );
}
