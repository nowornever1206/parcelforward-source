"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { cCreateBox, cSuggestBoxes } from "@/app/actions/c";
import { Alert, Badge, Button, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import type { Suggestion } from "@/server/c/packSuggest";

const kg = (v: number) => v.toLocaleString("vi-VN", { maximumFractionDigits: 2 });

export function NewBox({ routes }: { routes: { id: number; name: string }[] }) {
  const router = useRouter();
  const { busy, error, run } = useServerAction();
  const suggest = useServerAction();
  const [routeId, setRouteId] = useState(String(routes[0]?.id ?? ""));
  const [plan, setPlan] = useState<Suggestion | null>(null);
  return (
    <div className="card card-pad stack-sm">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <div className="row-wrap" style={{ alignItems: "flex-end" }}>
        <Select label="Tuyến của thùng" value={routeId} onChange={(e) => { setRouteId(e.target.value); setPlan(null); }}>
          {routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </Select>
        <Button icon="plus" loading={busy} onClick={() => run(() => cCreateBox(Number(routeId)), (d) => router.push(`/ops/boxes/${d.code}`))}>Tạo thùng mới</Button>
        {/* Unit 17: advice only. reload = false, nothing changed on the server. */}
        <Button variant="outline" icon="package" loading={suggest.busy} onClick={() => suggest.run(() => cSuggestBoxes(Number(routeId)), setPlan, false)}>Gợi ý xếp thùng</Button>
      </div>
      <div aria-live="polite" className="stack-sm">
        {suggest.error ? <Alert tone="warning">{suggest.error}</Alert> : null}
        {plan && !suggest.error ? (
          plan.boxes.length === 0 ? <p className="small muted">Không có đơn chờ đóng thùng trên tuyến này.</p> : (
            <>
              <p className="small"><strong>Cần {plan.boxes.length} thùng</strong> · tối đa {kg(plan.maxKg)} kg mỗi thùng</p>
              <ol className="pack-plan" aria-label="Gợi ý xếp thùng">
                {plan.boxes.map((b, i) => (
                  <li key={i}>
                    <div className="top">
                      <span className="strong">Thùng {i + 1}</span>
                      <span className="small">{kg(b.kg)} kg {b.overweight ? <Badge tone="danger">Quá cân</Badge> : null}</span>
                    </div>
                    <div className="small mono">{b.items.map((it) => `${it.code} × ${it.parcels}`).join(" · ")}</div>
                  </li>
                ))}
              </ol>
            </>
          )
        ) : null}
        {plan && plan.noWeight > 0 ? <p className="tiny muted">{plan.noWeight} đơn chưa có cân nên chưa xếp.</p> : null}
      </div>
    </div>
  );
}
