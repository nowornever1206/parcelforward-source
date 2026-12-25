import { OrderTimeline } from "@/components/c/OrderProgress";
import { Alert, Badge, Card, CardBody, CardHead } from "@/components/ui";
import { customerStatusText, type CStatus } from "@/lib/c/labels";

export type CTrackView = {
  code: string; status: CStatus; statusVi: string; agencyName: string; routeName: string; parcels: string[];
  sendMode: "pickup" | "dropoff"; quote: { feeVnd: number; confirmed: boolean } | null; feeVnd: number | null;
  international?: boolean; destCountry?: string; ellieTracking?: string | null;
};

const vnd = (v: number) => `${v.toLocaleString("vi-VN")} ₫`;

// Consolidation order found with code + sender phone: read-only progress for the customer, no login.
export function TrackC({ order: o }: { order: CTrackView }) {
  return (
    <main className="pub-wrap narrow stack-lg" id="main">
      <div>
        <h1>Theo dõi đơn gửi hàng</h1>
        <p className="small muted">Đơn <span className="mono" data-testid="order-code">{o.code}</span> · {o.agencyName} · {o.routeName}</p>
        <span data-testid="track-status"><Badge tone="info">{customerStatusText(o.status, o.statusVi)}</Badge></span>
      </div>
      {o.ellieTracking ? (
        <Alert tone="success" title="Đã giao hãng"><span data-testid="ellie-tracking">Mã vận đơn: <strong className="mono">{o.ellieTracking}</strong></span>{o.destCountry ? <> · đi {o.destCountry}</> : null}.</Alert>
      ) : null}
      {o.status === "cancelled" ? (
        <Alert tone="danger" title="Đơn này đã bị hủy">Liên hệ đại lý nếu bạn vẫn muốn gửi hàng.</Alert>
      ) : (
        <Card>
          <CardHead title="Đơn của bạn đang ở đâu" icon="map-pin" as="h2" />
          <CardBody><OrderTimeline status={o.status} statusVi={o.statusVi} /></CardBody>
        </Card>
      )}
      {o.quote ? (
        <Card>
          <CardHead title="Báo giá" icon="tag" as="h2" />
          <CardBody><p>Cước: <strong>{vnd(o.quote.feeVnd)}</strong> · {o.quote.confirmed ? "bạn đã đồng ý" : "chờ bạn xác nhận trên link khai báo"}</p></CardBody>
        </Card>
      ) : o.feeVnd !== null ? (
        <Card><CardBody><p>Cước đã chốt: <strong>{vnd(o.feeVnd)}</strong></p></CardBody></Card>
      ) : null}
      {o.parcels.length ? (
        <Card>
          <CardHead title={`Mã kiện (${o.parcels.length})`} icon="box" as="h2" />
          <CardBody><ul className="plain-list mono stack-sm" data-testid="track-parcels">{o.parcels.map((p) => <li key={p}>{p}</li>)}</ul></CardBody>
        </Card>
      ) : null}
      <p className="small muted">Khai báo, sửa, đồng ý giá: mở link đại lý đã gửi.</p>
    </main>
  );
}
