"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { cCreateMasterBag } from "@/app/actions/c";
import { Alert, Button, Card, CardBody, CardHead, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

export function NewBag({ routes }: { routes: { id: number; name: string }[] }) {
  const router = useRouter();
  const { busy, error, run } = useServerAction();
  const [routeId, setRouteId] = useState(String(routes[0]?.id ?? ""));

  return (
    <Card>
      <CardHead title="Tạo bao tổng mới" icon="box" as="h2" />
      <CardBody>
        <div className="stack">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <p className="small muted">2–50 thùng đã niêm phong, cùng tuyến, 1 dây seal.</p>
          <div className="row-wrap" style={{ alignItems: "flex-end", gap: 10 }}>
            <Select label="Tuyến vận chuyển" value={routeId} onChange={(e) => setRouteId(e.target.value)}>
              {routes.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
            </Select>
            <Button icon="plus" loading={busy} onClick={() => run(() => cCreateMasterBag(Number(routeId)), (d) => router.push(`/ops/bags/${d.code}`))}>
              Tạo bao tổng
            </Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
