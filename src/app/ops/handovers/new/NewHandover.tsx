"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { cCreateHandover } from "@/app/actions/c";
import { Alert, Button, Card, CardBody, CardHead, Checkbox, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

type Opt = { code: string; label: string; routeId?: number };

// The giver lists what it hands over (parcels, sealed boxes, or 1-tap SPX Master Bags);
// the receiver then scans and confirms on its own phone.
export function NewHandover({
  mode,
  heldParcels,
  pendingParcels = {},
  trips,
  tripBoxes,
  sealedBoxes,
  sealedBags = [],
}: {
  mode: "driver" | "agency" | "admin";
  heldParcels: string[];
  pendingParcels?: Record<string, number>;
  trips: Opt[];
  tripBoxes: Record<string, string[]>;
  sealedBoxes: Opt[];
  sealedBags?: Opt[];
}) {
  const router = useRouter();
  const { busy, error, run } = useServerAction();
  const [kind, setKind] = useState<"driver_agency" | "trip_partner" | "agency_trip">(
    mode === "agency" ? "agency_trip" : mode === "admin" ? "trip_partner" : heldParcels.length ? "driver_agency" : "trip_partner",
  );
  // Parcels already on a handover the warehouse has not confirmed cannot go on a second one: not pre-selected.
  const [picked, setPicked] = useState<string[]>(mode === "driver" ? heldParcels.filter((p) => !pendingParcels[p]) : []);
  const [pickedBags, setPickedBags] = useState<string[]>([]);
  const [trip, setTrip] = useState(trips[0]?.code ?? "");
  const toggle = (c: string) => setPicked((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));
  const toggleBag = (c: string) => setPickedBags((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));

  const selectedRouteId = trips.find((t) => t.code === trip)?.routeId;
  const visibleBoxes = selectedRouteId ? sealedBoxes.filter((b) => !b.routeId || b.routeId === selectedRouteId) : sealedBoxes;
  const visibleBags = selectedRouteId ? sealedBags.filter((g) => !g.routeId || g.routeId === selectedRouteId) : sealedBags;

  const subjects =
    kind === "driver_agency"
      ? picked.map((p) => `parcel:${p}`)
      : kind === "trip_partner"
        ? (tripBoxes[trip] ?? []).map((b) => `box:${b}`)
        : [
            ...pickedBags.filter((g) => visibleBags.some((x) => x.code === g)).map((g) => `bag:${g}`),
            ...picked.filter((b) => visibleBoxes.some((x) => x.code === b)).map((b) => `box:${b}`),
          ];

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {mode === "driver" ? (
        <Select label="Loại bàn giao" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="driver_agency">Tài xế → Kho đại lý (kiện đã gom)</option>
          <option value="trip_partner">Xe gom → Đơn vị trung chuyển (cả chuyến)</option>
        </Select>
      ) : null}

      {kind === "driver_agency" ? (
        <Card>
          <CardHead title={`Kiện bạn đang giữ (${heldParcels.length})`} icon="package" as="h2" />
          <CardBody>
            {heldParcels.length === 0 ? <p className="small muted">Bạn không giữ kiện nào.</p> : heldParcels.map((p) => (
              <Checkbox key={p} checked={picked.includes(p)} onChange={() => toggle(p)} disabled={Boolean(pendingParcels[p])}>
                <span className="mono">{p}</span>{pendingParcels[p] ? <span className="small muted"> · đang ở phiếu <a href={`/ops/handovers/${pendingParcels[p]}`}>#{pendingParcels[p]}</a>, chờ kho xác nhận</span> : null}
              </Checkbox>
            ))}
          </CardBody>
        </Card>
      ) : null}

      {kind !== "driver_agency" ? (
        <Select label="Chuyến gom" value={trip} onChange={(e) => setTrip(e.target.value)}>
          {trips.length === 0 ? <option value="">Chưa có chuyến</option> : trips.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
        </Select>
      ) : null}
      {kind !== "driver_agency" && trips.length === 0 ? (
        <Alert tone="info">
          {mode === "admin"
            ? <>Chưa có chuyến gom đang mở. Tạo chuyến ở mục <Link href="/ops/trips">Chuyến gom</Link>.</>
            : "Chưa có chuyến gom đang mở. Chờ chủ hệ thống tạo chuyến."}
        </Alert>
      ) : null}

      {kind === "agency_trip" && visibleBags.length > 0 ? (
        <Card>
          <CardHead title="Bao tổng đã kẹp seal" icon="box" as="h2" />
          <CardBody>
            {visibleBags.map((g) => (
              <Checkbox key={g.code} checked={pickedBags.includes(g.code)} onChange={() => toggleBag(g.code)}>{g.label}</Checkbox>
            ))}
          </CardBody>
        </Card>
      ) : null}

      {kind === "agency_trip" ? (
        <Card>
          <CardHead title="Thùng đã niêm phong cùng tuyến" icon="lock" as="h2" />
          <CardBody>
            {visibleBoxes.length === 0 ? <p className="small muted">Chưa có thùng niêm phong cùng tuyến với chuyến đã chọn.</p> : visibleBoxes.map((b) => (
              <Checkbox key={b.code} checked={picked.includes(b.code)} onChange={() => toggle(b.code)}>{b.label}</Checkbox>
            ))}
          </CardBody>
        </Card>
      ) : null}

      {kind === "trip_partner" ? <p className="small">Sẽ bàn giao {(tripBoxes[trip] ?? []).length} thùng đang trên chuyến.</p> : null}

      <Button
        size="lg"
        icon="check"
        loading={busy}
        disabled={!subjects.length}
        onClick={() => run(() => cCreateHandover({ kind, subjects, tripCode: kind === "driver_agency" ? undefined : trip }), (d) => router.push(`/ops/handovers/${d.id}`))}
      >
        Tạo phiếu bàn giao ({subjects.length} mục)
      </Button>
    </div>
  );
}
