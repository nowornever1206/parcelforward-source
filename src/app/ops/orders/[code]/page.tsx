import type { Metadata } from "next";
import { itemText } from "@/lib/c/units";
import Link from "next/link";
import { Suspense } from "react";
import { CStatusBadge, dt, vnd } from "@/components/c/CBadge";
import { Icon } from "@/components/icons/Icon";
import { Alert, Badge, Card, CardBody, CardHead, KeyValue, Skeleton } from "@/components/ui";
import { INCIDENT_TYPE, incidentStageVi } from "@/lib/c/labels";
import { orderPageData } from "@/server/c/pages";
import { PiiPending } from "./PiiPending";
import type { transferredOrderSummary } from "@/server/c/orders";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { AssignOrder } from "./AssignOrder";
import { OrderActions } from "./OrderActions";
import { specialLabel } from "@/lib/c/goods";

const MEDIA_PURPOSE_VI: Record<string, string> = { declare: "Ảnh khách chụp", inspect: "Ảnh kiểm thực tế", ellie_receipt: "Phiếu nhận của hãng", pack: "Video đóng gói", incident: "Sự cố", delivery: "Giao hàng", other: "Khác" };

export const metadata: Metadata = { title: "Chi tiết đơn" };

const ACTION_VI: Record<string, string> = {
  "c.order.created": "Tạo đơn", "c.order.declared": "Khách khai / sửa", "c.handover.pickup": "Tài xế nhận từ khách",
  "c.handover.confirmed": "Xác nhận bàn giao", "c.check.started": "Bắt đầu kiểm (khóa sửa)", "c.check.submitted": "Nhập kết quả kiểm",
  "c.order.unblocked": "Quản lý gỡ chặn", "c.order.edited": "Quản lý sửa", "c.incident.opened": "Báo sự cố", "c.ledger.customer": "Ghi thu khách",
  "c.order.link_regenerated": "Tạo link mới", "c.partner.delivered": "Đã giao người nhận", "c.partner.refused": "Người nhận từ chối",
  "c.cod.remitted_to_owner": "Thu hộ: nộp chủ hệ thống", "c.cod.paid_to_agency": "Thu hộ: chuyển đại lý", "c.cod.paid_to_customer": "Thu hộ: trả khách",
  "c.media.viewed": "Xem ảnh/video", "c.order.assigned": "Giao đơn cho nhân viên",
  "c.order.transferred": "Điều chuyển đại lý", "c.order.pic_claimed": "Nhận phụ trách đơn tại kho",
  "c.order.quoted": "Báo giá cho khách", "c.order.quote_confirmed": "Khách đồng ý báo giá", "c.order.cancelled": "Hủy đơn",
  "c.order.pdf_exported": "Tải hồ sơ PDF", "c.order.pii_change_approved": "Chủ hệ thống duyệt đổi người nhận", "c.order.pii_change_rejected": "Chủ hệ thống từ chối đổi người nhận", "c.link.opened": "Khách mở link khai báo", "c.link.device_verified": "Khách xác minh máy mới mở link",
  "c.handover.created": "Tạo phiếu bàn giao", "c.handover.scanned": "Quét hàng khi bàn giao", "c.handover.cancelled": "Hủy phiếu bàn giao",
  "c.incident.closed": "Đóng sự cố", "c.box.item_added": "Cho vào thùng", "c.box.item_removed": "Lấy ra khỏi thùng",
  "c.box.sealed": "Niêm phong thùng", "c.box.released": "Chủ hệ thống thả thùng bị giữ", "c.trip.handed_ellie": "Giao hãng",
  "c.media.purged": "Xóa ảnh/video hết hạn lưu", "c.privacy.exported": "Xuất dữ liệu cá nhân theo yêu cầu", "c.privacy.erased": "Xóa dữ liệu cá nhân theo yêu cầu",
};

export default function OpsOrderPage({ params }: PageProps<"/ops/orders/[code]">) {
  return (
    <Suspense fallback={<Skeleton height={400} />}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const db = await getDb();
  const data = await orderPageData(db, user, decodeURIComponent((await params).code));
  if (!data) return <Alert tone="danger">Không tìm thấy đơn, hoặc đơn không thuộc đại lý của bạn.</Alert>;
  if (data.summary) return <TransferredSummary s={data.summary} />;
  const { o, chain, transferTargets, ellie, staff, piiPending } = data;
  const payer = o.payer === "receiver" ? "Người nhận trả" : o.payer === "sender" ? "Người gửi trả" : "—";
  const mode = o.deliveryMode === "door" ? "Giao tận nơi" : o.deliveryMode === "depot" ? "Nhận tại bãi" : "—";
  return (
    <div className="stack-lg">
      <div className="spread" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        <div>
          <Link href="/ops/orders" className="small">← Đơn gom</Link>
          <h1 className="mono" data-testid="order-code">{o.code}</h1>
          <p className="small muted">ĐL {o.agency.code} · {o.route.name} · tạo bởi {o.createdBy} · {dt(o.createdAt)}</p>
          {user.role !== "driver" ? (
            <div className="row-wrap" style={{ marginTop: 8, gap: 8 }}>
              <a className="btn btn-outline" href={`/api/c-report/order/${encodeURIComponent(o.code)}`}><Icon name="download" size={18} />Tải hồ sơ PDF</a>
              <Link className="btn btn-ghost" href={`/print/c/order/${encodeURIComponent(o.code)}`}><Icon name="tag" size={18} />In tem kiện</Link>
            </div>
          ) : null}
        </div>
        <div className="stack-sm" style={{ alignItems: "flex-end" }}>
          <span data-testid="order-status">{o.intl && o.status === "handed" ? <Badge tone="success">Đã giao hãng</Badge> : <CStatusBadge status={o.status} label={o.statusVi} />}</span>
          {o.intl ? <Badge tone="info">Quốc tế · {o.intl.countryVi || "chưa chọn nước"}</Badge> : null}
          {(user.role === "admin" || user.role === "manager") && o.originAgency.code !== o.agency.code ? <Badge tone="info">Đại lý gốc: ĐL {o.originAgency.code} → Xử lý: ĐL {o.agency.code}</Badge> : null}
          {o.pic ? <span className="small">Người chịu trách nhiệm: <strong>{o.pic}</strong></span> : null}
        </div>
      </div>

      {o.status === "blocked" ? (
        <Alert tone="danger" title="Đơn bị chặn: không chuyển bước được">
          {o.blockReason}{" "}
          {o.boxes.some((b) => b.status === "held")
            ? <>Thùng chứa đơn đang bị giữ khi bàn giao: chỉ chủ hệ thống gỡ được, bằng cách xác nhận trên trang thùng {o.boxes.filter((b) => b.status === "held").map((b) => <Link key={b.code} href={`/ops/boxes/${b.code}`} className="mono">{b.code} </Link>)}.</>
            : "Chỉ quản lý đại lý gỡ được (xác nhận điều chỉnh hoặc theo phiếu sự cố)."}
        </Alert>
      ) : null}
      {o.resolution ? <Alert tone="info" title="Đã gỡ chặn">{o.resolution.text} · {o.resolution.by} · {dt(o.resolution.at)}</Alert> : null}
      {o.checked?.weightWarning ? <Alert tone="warning">Cân kho lệch nhiều so với khách khai (chỉ cảnh báo).</Alert> : null}

      {o.cancel ? <Alert tone="danger">Đơn đã hủy: {o.cancel.reason}</Alert> : null}
      {o.specialGoods.length ? <Alert tone="warning" title="Hàng cần lưu ý (khách khai)"><span data-testid="special-goods">{o.specialGoods.map(specialLabel).join("; ")}</span>. Mở kiểm tra và chụp ảnh trước khi niêm phong.</Alert> : null}
      {o.status === "declared" ? (
        <Alert tone={o.quote?.confirmedAt ? "success" : "info"} title="Báo giá">
          <span data-testid="quote-status">{!o.quote ? `Chưa báo giá.${o.estimateVnd !== null ? ` Giá tạm tính theo cân khai: ${vnd(o.estimateVnd)}.` : ""}` : o.quote.confirmedAt ? `Khách đã đồng ý ${vnd(o.quote.feeVnd)} lúc ${dt(o.quote.confirmedAt)}.` : `Đã báo ${vnd(o.quote.feeVnd)} (${o.quote.by ?? ""}, ${dt(o.quote.at)}), chờ khách xác nhận.`}</span>
          {" "}Cách gửi: <strong>{o.sendMode === "dropoff" ? "khách tự mang tới đại lý" : "tài xế tới lấy"}</strong>.
        </Alert>
      ) : null}
      {user.role === "driver" && o.status === "declared" && o.sendMode === "pickup" && o.quote?.confirmedAt ? (
        <div><Link className="btn btn-primary" href={`/ops/pickup/${encodeURIComponent(o.code)}`}><Icon name="package" size={18} />Nhận hàng từ khách</Link></div>
      ) : null}

      {piiPending ? <PiiPending code={o.code} pending={piiPending} owner={user.role === "admin"} /> : null}

      <OrderActions
        order={{ code: o.code, status: o.status, version: o.version, locked: o.locked, blind: o.blind, codVnd: o.codVnd, receiver: o.receiver, payer: o.payer, deliveryMode: o.deliveryMode, feeVnd: o.feeVnd, checked: o.checked, canCancel: o.canCancel, canClaimPic: o.canClaimPic, canTransfer: o.canTransfer, canQuote: o.canQuote, canDropoff: o.canDropoff, quoteFeeVnd: o.quote?.feeVnd ?? o.estimateVnd, inspectPhotos: o.media.filter((m) => m.purpose === "inspect").length, incidents: o.incidents.filter((i) => i.status === "open").map((i) => ({ id: i.id, label: `#${i.id} ${INCIDENT_TYPE[i.type] ?? i.type}` })) }}
        role={user.role}
        transferTargets={transferTargets}
        ellie={ellie}
      />

      {user.role === "manager" || user.role === "admin" ? (
        <AssignOrder code={o.code} staff={staff} assignee={o.assignee} pic={o.pic} />
      ) : null}

      <div className="grid-2">
        <Card>
          <CardHead title="Khách khai (bản gốc)" icon="clipboard" as="h2" action={o.locked ? <Badge>Đã khóa</Badge> : <Badge tone="info">Khách còn sửa được</Badge>} />
          <CardBody>
            {o.blind ? <Alert tone="info">Đang kiểm mù: số khách khai được ẩn tới khi bạn nhập kết quả đếm.</Alert> : o.declared ? (
              <div className="stack-sm">
                <KeyValue rows={[["Số kiện", String(o.declared.parcels)], ["Số món", String(o.declared.items)], ["Cân nặng", `${o.declared.weightKg} kg`], ["Khai lúc", dt(o.declared.at)]]} />
                <ul className="plain-list small">{o.declared.itemList.map((i, k) => <li key={k}>• {itemText(i)}</li>)}</ul>
                {o.declared.note ? <p className="small muted">Ghi chú: {o.declared.note}</p> : null}
                <p className="small muted" data-testid="consent">{o.consent ? `Đồng ý chính sách dữ liệu (phiên bản ${o.consent.policyVersion}) và cam kết không gửi hàng cấm lúc ${dt(o.consent.at)}` : "Chưa ghi nhận đồng ý chính sách dữ liệu."}</p>
              </div>
            ) : <p className="small muted">Khách chưa khai.</p>}
          </CardBody>
        </Card>
        <Card>
          <CardHead title="Kho kiểm thực tế" icon="check-circle" as="h2" />
          <CardBody>
            {o.checked ? <KeyValue rows={[["Số kiện", String(o.checked.parcels)], ["Số món", String(o.checked.items)], ["Cân nặng", `${o.checked.weightKg} kg`], ["Kiểm lúc", dt(o.checked.at)]]} /> : <p className="small muted">Chưa kiểm.</p>}
          </CardBody>
        </Card>
        {/* Unit 05: drivers get no customer fields, so no card. */}
        {o.sender && o.receiver ? (
          <Card>
            <CardHead title="Người gửi → người nhận" icon="users" as="h2" action={user.role !== "admin" ? <Badge tone="info">Thông tin khách được ẩn</Badge> : undefined} />
            <CardBody>
                            <KeyValue rows={[
                ["Người gửi", `${o.sender.name || "—"} · ${o.sender.phone}`], [o.sendMode === "dropoff" ? "Địa chỉ người gửi (tự mang tới)" : "Lấy hàng tại", o.sender.address || "—"],
                ["Người nhận", `${o.receiver.name || "—"} · ${o.receiver.phone || ""}`],
                ...(o.intl ? [
                  ["Nước nhận", o.intl.countryVi || "—"], ["Địa chỉ", [o.receiver.address, o.intl.city, o.receiver.province, o.intl.postcode].filter(Boolean).join(", ") || "—"],
                  ["Giá trị khai", o.intl.declaredValueUsd === null ? "—" : `${o.intl.declaredValueUsd.toLocaleString("vi-VN")} USD`],
                  ["Mã vận đơn", o.intl.ellieTracking ?? "Chưa giao hãng"],
                ] as [string, string][] : [
                  ["Giao tới", `${o.receiver.address} ${o.receiver.province}`.trim() || "—"],
                  ["Cách giao", mode], ["Cước", payer], ["Thu hộ", o.codVnd ? vnd(o.codVnd) : "Không"],
                ] as [string, string][]),
              ]} />
            </CardBody>
          </Card>
        ) : null}
        <Card>
          <CardHead title="Kiện và thùng" icon="box" as="h2" action={o.parcels.length ? (
            <div className="row-wrap">
              {user.role !== "driver" ? (
                <>
                  <a className="btn btn-outline btn-sm" href={`/print/c/order/${o.code}`} target="_blank" rel="noreferrer"><Icon name="tag" size={18} />In tem kiện</a>
                  <a className="btn btn-outline btn-sm" href={`/print/c/bill/${o.code}`} target="_blank" rel="noreferrer"><Icon name="file" size={18} />In bill cho khách</a>
                </>
              ) : null}
              <a className="btn btn-outline btn-sm" href={`/print/c/sheet?order=${encodeURIComponent(o.code)}`} target="_blank" rel="noreferrer"><Icon name="file" size={18} />Tờ tem A4</a>
              <a className="btn btn-outline btn-sm" href={`/print/c/show?order=${encodeURIComponent(o.code)}`} target="_blank" rel="noreferrer"><Icon name="scan" size={18} />Tem lớn để quét</a>
            </div>
          ) : undefined} />
          <CardBody>
            <ul className="plain-list small stack-sm" data-testid="parcels">
              {o.parcels.map((p) => <li key={p.code} className="spread"><span className="mono">{p.code}</span><span className="muted">đang giữ: {p.holder || "—"}</span></li>)}
            </ul>
            {o.boxes.length ? <p className="small" style={{ marginTop: 8 }}>Trong thùng: {o.boxes.map((b) => <Link key={b.code} href={`/ops/boxes/${b.code}`} className="mono">{b.code} ({b.parcels} kiện) </Link>)}</p> : null}
            {chain.length ? (
              <details style={{ marginTop: 8 }} data-testid="custody-chain">
                <summary className="small">Chuỗi người giữ hàng ({chain.length} lần đổi tay)</summary>
                <ol className="small stack-sm" style={{ marginTop: 6 }}>
                  {chain.map((m, i) => (
                    <li key={i}>
                      <span className="muted">{dt(m.at)}</span> · <span className="mono">{m.subject}</span>: {m.from} → <strong>{m.to}</strong>
                      <div className="tiny muted">{m.reason}{m.handoverId ? <> · <Link href={`/ops/handovers/${m.handoverId}`}>phiếu #{m.handoverId}</Link></> : null}{m.tripCode ? ` · chuyến ${m.tripCode}` : ""}</div>
                    </li>
                  ))}
                </ol>
              </details>
            ) : null}
          </CardBody>
        </Card>
      </div>

      <div className="grid-2">
        <Card>
          <CardHead title="Thu hộ và thu khách" icon="credit-card" as="h2" />
          <CardBody>
            <KeyValue rows={[
              ["Thu hộ đã thu", vnd(o.cod.collected)], ["Đang ở trung chuyển", vnd(o.cod.atPartner)], ["Đang ở chủ hệ thống", vnd(o.cod.atOwner)],
              ["Đang ở đại lý", vnd(o.cod.atAgency)], ["Đã trả khách", vnd(o.cod.toCustomer)],
              ["Phí đại lý thu khách", o.feeVnd === null ? "Chưa đặt" : vnd(o.feeVnd)], ["Khách còn nợ", vnd(o.custBalanceVnd)],
            ]} />
          </CardBody>
        </Card>
        <Card>
          <CardHead title={`Sự cố (${o.incidents.length})`} icon="alert" as="h2" />
          <CardBody>
            {o.incidents.length === 0 ? <p className="small muted">Không có.</p> : (
              <ul className="plain-list stack-sm">
                {o.incidents.map((i) => (
                  <li key={i.id} className="small">
                    <strong>#{i.id} {INCIDENT_TYPE[i.type] ?? i.type}</strong> · {i.status === "open" ? "đang mở" : "đã đóng"} · khâu: {incidentStageVi(i.stage)} · đang giữ: {i.holder ?? "—"} · báo bởi {i.reporter}
                    <div>{i.note}{i.mediaId ? <> · <a href={`/api/c-media/${i.mediaId}`} target="_blank" rel="noreferrer">ảnh</a></> : null}</div>
                    {i.resolution ? <div className="muted">Giải quyết: {i.resolution}</div> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHead title={`Ảnh và video (${o.media.length})`} icon="image" as="h2" />
          <CardBody>
            {o.media.length === 0 ? <p className="small muted">Chưa có.</p> : (
              <ul className="plain-list small stack-sm" data-testid="order-media">
                {o.media.map((m) => (
                  <li key={m.id}>
                    <a href={`/api/c-media/${m.id}`} target="_blank" rel="noreferrer">{MEDIA_PURPOSE_VI[m.purpose] ?? m.purpose} ({m.kind === "video" ? "video" : "ảnh"})</a> · {dt(m.at)}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHead title="Nhật ký (chỉ ghi thêm)" icon="clock" as="h2" />
        <CardBody>
          <ul className="plain-list stack-sm small" data-testid="history">
            {o.history.map((h, i) => {
              const d = h.detail as { changes?: { field: string; from: unknown; to: unknown }[]; reason?: string };
              return (
                <li key={i} className={h.outcome === "failure" ? "muted" : ""}>
                  {dt(h.at)} · <strong>{h.actor}</strong> · {ACTION_VI[h.action] ?? h.action}{h.outcome === "failure" ? " (bị từ chối)" : ""}
                  {d.changes?.length ? <div>{d.changes.map((c) => `${c.field}: ${String(c.from ?? "—")} → ${String(c.to)}`).join("; ")}{d.reason ? ` · Lý do: ${d.reason}` : ""}</div> : null}
                </li>
              );
            })}
          </ul>
        </CardBody>
      </Card>
    </div>
  );
}

// Unit 09: the origin agency's manager after the order moved to another agency: code, status, agencies, money.
function TransferredSummary({ s }: { s: Awaited<ReturnType<typeof transferredOrderSummary>> }) {
  return (
    <div className="stack-lg" data-testid="transferred-summary">
      <div>
        <Link href="/ops/orders" className="small">← Đơn gom</Link>
        <h1 className="mono" data-testid="order-code">{s.code}</h1>
        <div className="row-wrap" style={{ gap: 8 }}>
          <span data-testid="order-status"><CStatusBadge status={s.status} label={s.statusVi} /></span>
          <Badge tone="info">Đại lý gốc: ĐL {s.originAgency.code} → Xử lý: ĐL {s.agency.code}</Badge>
        </div>
      </div>
      <Alert tone="info">Đơn đã điều chuyển sang ĐL {s.agency.code} · {s.agency.name}{s.transfer ? ` lúc ${dt(s.transfer.at)}: ${s.transfer.reason}` : ""}.</Alert>
      <Card>
        <CardHead title="Tiền của đơn" icon="credit-card" as="h2" />
        <CardBody>
          <KeyValue rows={[
            ["Phí đại lý thu khách", s.feeVnd === null ? "Chưa đặt" : vnd(s.feeVnd)], ["Khách đã trả", vnd(s.custPaidVnd)], ["Thu hộ", s.codVnd ? vnd(s.codVnd) : "Không"],
          ]} />
        </CardBody>
      </Card>
    </div>
  );
}
