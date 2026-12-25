"use client";

import { useState } from "react";
import { cCreateRoute, cSetRouteActive, cUpdateRoute } from "@/app/actions/cAdmin";
import { Alert, Badge, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import type { RouteRow } from "@/server/c/routes";
import { VN_PROVINCES } from "@/lib/vnProvinces";

const vnd = (v: number) => `${v.toLocaleString("vi-VN")} ₫`;

export function RoutesManager({ routes }: { routes: RouteRow[] }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [editing, setEditing] = useState<number | null>(null);
  const [form, setForm] = useState({ name: "", rate: "", divisor: "", dest: [] as string[] });
  const [add, setAdd] = useState({ code: "", name: "", rate: "", divisor: "5000" });

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {routes.some((r) => r.active && r.rateIsSample) ? (
        <Alert tone="warning" title="Có tuyến đang dùng giá mẫu">Lưu giá thật để bỏ nhãn.</Alert>
      ) : null}

      <Card>
        <CardHead title={`Tuyến (${routes.length})`} icon="map-pin" as="h2" />
        <CardBody>
          <ul className="plain-list stack" data-testid="routes">
            {routes.map((r) => (
              <li key={r.id} className="stack-sm" data-testid={`route-${r.code}`}>
                <div className="spread" style={{ flexWrap: "wrap" }}>
                  <span>
                    <strong className="mono">{r.code}</strong> · {r.name} · <strong>{vnd(r.ratePerKgVnd)}/kg</strong> · số chia {r.divisor}{" "}
                    {r.rateIsSample ? <Badge tone="warning">Giá mẫu</Badge> : null} {r.active ? null : <Badge>Đã tắt</Badge>}
                    <br /><span className="tiny muted">{r.kind === "international" ? "Quốc tế: mọi nước khách chọn" : r.destProvinces.length ? `Giao tới: ${r.destProvinces.join(", ")}` : "Giao tới: mọi tỉnh/thành (chưa chọn tỉnh riêng)"}</span>
                  </span>
                  <span className="row-wrap">
                    <Button size="sm" variant="outline" icon="edit" onClick={() => { setEditing(r.id); setForm({ name: r.name, rate: String(r.ratePerKgVnd), divisor: String(r.divisor), dest: r.destProvinces }); }}>Sửa {r.code}</Button>
                    <Button size="sm" variant="outline" icon={r.active ? "x-circle" : "check-circle"} loading={busy} onClick={() => run(() => cSetRouteActive(r.id, !r.active), () => setNotice(r.active ? `Đã tắt tuyến ${r.code}.` : `Đã bật tuyến ${r.code}.`))}>
                      {r.active ? `Tắt ${r.code}` : `Bật ${r.code}`}
                    </Button>
                  </span>
                </div>
                {editing === r.id ? (
                  <div className="stack-sm">
                    <div className="grid-4 parcel-grid">
                      <Input label="Tên tuyến" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                      <Input label="Giá gom (VND/kg)" inputMode="numeric" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} />
                      <Input label="Số chia thể tích" hint="Cân thể tích = dài × rộng × cao (cm) ÷ số chia." inputMode="numeric" value={form.divisor} onChange={(e) => setForm({ ...form, divisor: e.target.value })} />
                    </div>
                    {r.kind === "domestic" ? (
                      <div className="stack-sm">
                        <span className="field-label">Tỉnh/thành tuyến này giao tới</span>
                        <span className="tiny muted">Khách chọn tỉnh nhận, hệ thống tự xếp đơn vào tuyến có tỉnh đó. Không chọn tỉnh nào = tuyến giao mọi tỉnh còn lại.</span>
                        <div className="chips" role="group" aria-label="Tỉnh/thành tuyến này giao tới">
                          {VN_PROVINCES.map((p) => (
                            <button key={p} type="button" className="chip" aria-pressed={form.dest.includes(p)} onClick={() => setForm({ ...form, dest: form.dest.includes(p) ? form.dest.filter((x) => x !== p) : [...form.dest, p] })}>{p}</button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    <div className="row-wrap">
                      <Button icon="check" loading={busy} onClick={() => run(() => cUpdateRoute(r.id, { name: form.name, ratePerKgVnd: Number(form.rate.replace(/[.s]/g, "")), divisor: Number(form.divisor.replace(/[.s]/g, "")), destProvinces: form.dest }), () => { setEditing(null); setNotice(`Đã lưu giá tuyến ${r.code}. Thùng lên xe từ bây giờ tính giá mới.`); })}>Lưu giá</Button>
                      <Button variant="ghost" icon="x" onClick={() => setEditing(null)}>Hủy</Button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>

      <Card>
        <CardHead title="Thêm tuyến" icon="plus" as="h2" />
        <CardBody>
          <div className="grid-4 parcel-grid">
            <Input label="Mã tuyến" value={add.code} onChange={(e) => setAdd({ ...add, code: e.target.value })} />
            <Input label="Tên tuyến mới" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} />
            <Input label="Giá gom tuyến mới (VND/kg)" inputMode="numeric" value={add.rate} onChange={(e) => setAdd({ ...add, rate: e.target.value })} />
            <Input label="Số chia tuyến mới" inputMode="numeric" value={add.divisor} onChange={(e) => setAdd({ ...add, divisor: e.target.value })} />
          </div>
          <div style={{ marginTop: 12 }}>
            <Button icon="plus" loading={busy} onClick={() => run(() => cCreateRoute({ code: add.code, name: add.name, ratePerKgVnd: Number(add.rate.replace(/[.s]/g, "")), divisor: Number(add.divisor.replace(/[.s]/g, "")) }), () => { setAdd({ code: "", name: "", rate: "", divisor: "5000" }); setNotice("Đã thêm tuyến."); })}>Thêm tuyến</Button>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
