"use client";

import Link from "next/link";
import { useState } from "react";
import {
  cancelAction, closeIncidentAction, completeAction, deleteMediaAction, paymentAction, reopenAction, reopenIncidentAction,
  verifyConfirmationAction,
} from "@/app/actions/admin";
import { openIncidentAction } from "@/app/actions/warehouse";
import { Icon } from "@/components/icons/Icon";
import { MediaCapture } from "@/components/media/MediaCapture";
import {
  Alert, Badge, Button, ButtonLink, Card, CardBody, CardHead, DataTable, EmptyState, Input, KeyValue, Modal, Select, StatusBadge,
  Tabs, Textarea, Timeline,
} from "@/components/ui";
import type { Column, TabItem } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { formatDateTime, formatKg, formatVnd } from "@/lib/format";
import { INCIDENT_TYPES, STAGE_VI } from "@/lib/lifecycle";
import { billableKgOfParcel, volumetricKg } from "@/lib/weight";
import type { OrderDetail, QuoteView } from "@/server/orders";

type Item = OrderDetail["items"][number];
type HistoryRow = { at: string; actor: string; action: string; outcome: string; detail: Record<string, unknown> };

const RESULT: Record<string, { text: string; tone?: "success" | "warning" | "danger" }> = {
  ok: { text: "Đúng", tone: "success" },
  missing: { text: "Thiếu", tone: "danger" },
  wrong: { text: "Sai", tone: "danger" },
  damaged: { text: "Hỏng", tone: "warning" },
};

const ACTION_VI: Record<string, string> = {
  "order.created": "Khách tạo đơn",
  "order.received": "Kho nhận hàng",
  "order.inspection_started": "Bắt đầu kiểm",
  "item.inspected": "Ghi kết quả kiểm",
  "item.extra_added": "Ghi hàng phát sinh",
  "parcels.measured": "Lưu số đo kiện",
  "order.processed": "Chốt xử lý kho",
  "order.shipment_info": "Lưu thông tin vận chuyển",
  "order.dispatched": "Đánh dấu đã gửi",
  "order.completed": "Hoàn tất đơn",
  "order.cancelled": "Hủy đơn",
  "order.reopened": "Mở lại xử lý kho",
  "media.uploaded": "Tải ảnh/video",
  "media.deleted": "Xóa ảnh/video",
  "quote.confirmed": "Khách xác nhận giá",
  "quote.rejected": "Khách từ chối giá",
  "quote.confirmation_verified": "Admin xác minh xác nhận của khách",
  "payment.recorded": "Ghi nhận thanh toán",
  "payment.adjusted": "Điều chỉnh thanh toán",
  "incident.opened": "Mở sự cố",
  "incident.closed": "Đóng sự cố",
  "incident.reopened": "Mở lại sự cố",
  "customer.lookup": "Khách tra cứu đơn",
};
const STEP_VI: Record<string, string> = { receive: "Nhận hàng", inspect: "Kiểm hàng", pack: "Đóng gói", other: "Khác" };

function QuoteRows({ q }: { q: QuoteView }) {
  return (
    <KeyValue
      rows={[
        ["Cân tính cước", formatKg(q.billableKg)],
        ["Đơn giá theo kg", <span key="r" className="num">{formatVnd(q.perKgVnd)}</span>],
        ["Giá theo cân", <span key="w" className="num">{formatVnd(Math.ceil(q.weightPriceVnd))}</span>],
        ["Giá tối thiểu", <span key="m" className="num">{formatVnd(q.minPriceVnd)}{q.minApplied ? " (đã áp dụng)" : ""}</span>],
        ["Phụ phí", <span key="s" className="num">{formatVnd(q.surchargesVnd)}</span>],
        ["Phí đóng gói", <span key="p" className="num">{formatVnd(q.packagingFeeVnd)}</span>],
        ["Tổng", <span key="t" className="num strong">{formatVnd(q.totalVnd)}</span>],
        ["Khóa giá lúc", formatDateTime(q.createdAt)],
      ]}
    />
  );
}

export function AdminOrderDetail({
  order, history, paymentMethods, maxVideoSeconds, divisor, staffName,
}: {
  order: OrderDetail;
  history: HistoryRow[];
  paymentMethods: string[];
  maxVideoSeconds: number;
  divisor: number;
  staffName: string;
}) {
  const { busy, error, notice, setNotice, run, refresh } = useServerAction();
  const [modal, setModal] = useState<null | "pay" | "cancel" | "reopen" | "incident" | "complete">(null);
  const [amount, setAmount] = useState("");
  const [payKind, setPayKind] = useState<"payment" | "adjustment">("payment");
  const [method, setMethod] = useState(paymentMethods[0] ?? "");
  const [ref, setRef] = useState("");
  const [text, setText] = useState("");
  const [incType, setIncType] = useState("other");
  const [incAction, setIncAction] = useState<null | { id: number; kind: "close" | "reopen" }>(null);
  const [delMedia, setDelMedia] = useState<string | null>(null);

  const closed = ["dispatched", "completed", "cancelled"].includes(order.stage);
  const owed = order.priceVnd === null ? null : order.priceVnd - order.paidVnd;
  const PAY_STATE: Record<string, string> = { unpaid: "Chưa thanh toán", partial: "Đã trả một phần", paid: "Đã trả đủ", overpaid: "Trả dư" };
  const openModal = (m: typeof modal) => { setText(""); setAmount(""); setRef(""); setModal(m); };

  const itemColumns: Column<Item>[] = [
    { key: "name", header: "Mặt hàng", render: (i) => <><div>{i.name}</div><div className="tiny muted">{i.categoryVi}</div></> },
    { key: "qty", header: "SL khai", align: "right", render: (i) => <span className="num">{i.qty}</span> },
    { key: "actual", header: "SL thực", align: "right", render: (i) => <span className="num">{i.actualQty ?? "—"}</span> },
    { key: "value", header: "Giá trị khai", align: "right", render: (i) => <span className="num">{formatVnd(i.declaredValueVnd)}</span> },
    { key: "result", header: "Kết quả kiểm", render: (i) => (i.result ? <><Badge tone={RESULT[i.result]?.tone}>{RESULT[i.result]?.text ?? i.result}</Badge>{i.note ? <div className="tiny muted">{i.note}</div> : null}</> : <span className="muted small">Chưa kiểm</span>) },
  ];

  const tabs: TabItem[] = [
    {
      id: "overview",
      label: "Tổng quan",
      icon: "dashboard",
      content: (
        <div className="grid-2">
          <Card>
            <CardHead title="Khách hàng (người gửi)" icon="user" as="h3" />
            <CardBody>
              <KeyValue rows={[["Họ tên", order.sender.name], ["Điện thoại", order.sender.phone], ["Email", order.sender.email], ["Địa chỉ", order.sender.address], ["Tạo lúc", formatDateTime(order.createdAt)]]} />
            </CardBody>
          </Card>
          <Card>
            <CardHead title="Người nhận" icon="map-pin" as="h3" />
            <CardBody>
              <KeyValue rows={[["Họ tên", order.recipient.name], ["Điện thoại", order.recipient.phone], ["Email", order.recipient.email], ["Địa chỉ", `${order.recipient.address} ${order.recipient.postal}`], ["Nước", order.country.nameVi]]} />
            </CardBody>
          </Card>
          <Card>
            <CardHead title="Trạng thái" icon="info" as="h3" />
            <CardBody>
              <KeyValue
                rows={[
                  ["Bước", STAGE_VI[order.stage]],
                  ["Giá", { estimated: "Mới ước tính", awaiting_confirmation: "Chờ khách xác nhận", confirmed: "Khách đã xác nhận", not_required: "Không cần xác nhận", rejected: "Khách từ chối" }[order.quoteState]],
                  ["Thanh toán", PAY_STATE[order.paymentState]],
                  ["Sự cố đang mở", String(order.incidents.filter((i) => i.status === "open").length)],
                  ...(order.receivedParcelCount !== null ? ([["Số kiện nhận", `${order.receivedParcelCount}${order.receiveNote ? ` · ${order.receiveNote}` : ""}`]] as [string, string][]) : []),
                ]}
              />
            </CardBody>
          </Card>
        </div>
      ),
    },
    {
      id: "items",
      label: "Hàng & kết quả kiểm",
      icon: "clipboard",
      content: (
        <div className="stack">
          <Card>
            <DataTable caption="Hàng hóa và kết quả kiểm" columns={itemColumns} rows={order.items} rowKey={(i) => String(i.id)} />
          </Card>
          {order.extras.length > 0 ? (
            <Card>
              <CardHead title="Hàng phát sinh (ngoài khai báo)" icon="alert" as="h3" />
              <CardBody>
                <ul className="plain-list">{order.extras.map((x) => <li key={x.id} className="spread"><span>{x.name} × {x.qty}</span><Badge tone="danger">Hàng thừa</Badge></li>)}</ul>
              </CardBody>
            </Card>
          ) : null}
        </div>
      ),
    },
    {
      id: "parcels",
      label: "Kiện",
      icon: "box",
      content: (
        <Card>
          <CardBody>
            <div className="stack">
              {order.parcels.map((p) => {
                const m = p.actual;
                const parcel = m ? { actualKg: m.kg, lengthCm: m.l, widthCm: m.w, heightCm: m.h } : null;
                return (
                  <div key={p.id} className="parcel-row">
                    <div className="spread"><strong>Kiện {p.seq}</strong>{parcel ? <Badge tone="info">{formatKg(billableKgOfParcel(parcel, divisor))} tính cước</Badge> : <Badge>Chưa đo</Badge>}</div>
                    <KeyValue
                      rows={[
                        ["Khách khai", `${formatKg(p.declared.kg)} · ${p.declared.l} × ${p.declared.w} × ${p.declared.h} cm`],
                        ...(parcel ? ([["Kho đo", `${formatKg(parcel.actualKg)} · ${parcel.lengthCm} × ${parcel.widthCm} × ${parcel.heightCm} cm`], ["Cân thể tích", formatKg(volumetricKg(parcel, divisor))]] as [string, string][]) : []),
                      ]}
                    />
                  </div>
                );
              })}
            </div>
          </CardBody>
        </Card>
      ),
    },
    {
      id: "media",
      label: `Ảnh & video (${order.media.length})`,
      icon: "camera",
      content: (
        <div className="stack">
          <Card>
            <CardHead title="Bằng chứng của đơn" icon="image" as="h3" />
            <CardBody>
              {order.media.length === 0 ? (
                <EmptyState icon="image" title="Chưa có ảnh hoặc video">Kho tải lên khi nhận, kiểm và đóng gói.</EmptyState>
              ) : (
                <div className="media-grid">
                  {order.media.map((m) => (
                    <figure key={m.id} className="media-tile">
                      {m.kind === "video" ? (
                        <video className="media-thumb" src={`/api/media/${m.id}`} controls preload="metadata" playsInline />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element -- private, auth-checked media stream
                        <img className="media-thumb" src={`/api/media/${m.id}`} alt={`Ảnh ${STEP_VI[m.step] ?? m.step}`} loading="lazy" />
                      )}
                      <figcaption className="small">
                        {STEP_VI[m.step] ?? m.step} · {m.by}
                        <div className="tiny muted">{formatDateTime(m.at)} · {(m.sizeBytes / 1048576).toFixed(1)} MB</div>
                        <div className="row-wrap" style={{ marginTop: 4 }}>
                          <a className="small" href={`/api/media/${m.id}`} target="_blank" rel="noreferrer"><Icon name="eye" size={14} /> Mở</a>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setText(""); setDelMedia(m.id); }}><Icon name="trash" size={16} />Xóa</button>
                        </div>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
            </CardBody>
          </Card>
          {!closed ? (
            <Card>
              <CardHead title="Thêm bằng chứng" icon="upload" as="h3" />
              <CardBody>
                <MediaCapture orderCode={order.code} step="other" maxVideoSeconds={maxVideoSeconds} stamp={{ orderCode: order.code, staffName }} onUploaded={() => refresh()} />
              </CardBody>
            </Card>
          ) : null}
          <p className="small muted">Khách không xem được. Mỗi lượt mở được ghi nhật ký.</p>
        </div>
      ),
    },
    {
      id: "price",
      label: "Giá",
      icon: "tag",
      content: (
        <div className="grid-2">
          <Card>
            <CardHead title="Giá ước tính (lúc tạo đơn)" icon="tag" as="h3" />
            <CardBody>{order.estimate ? <QuoteRows q={order.estimate} /> : <span className="muted">—</span>}</CardBody>
          </Card>
          <Card>
            <CardHead title="Giá chính thức (lúc kho chốt)" icon="lock" as="h3" />
            <CardBody>
              {order.official ? <QuoteRows q={order.official} /> : <span className="muted">Chưa tính.</span>}
              {order.rejectReason ? <Alert tone="danger" title="Khách từ chối giá">{order.rejectReason}</Alert> : null}
            </CardBody>
          </Card>
        </div>
      ),
    },
    {
      id: "payment",
      label: "Thanh toán & gửi đi",
      icon: "credit-card",
      content: (
        <div className="stack">
          <Card>
            <CardHead title="Thanh toán" icon="credit-card" as="h3" action={<Button size="sm" icon="plus" onClick={() => { setPayKind("payment"); openModal("pay"); }} disabled={order.stage === "cancelled"}>Ghi nhận thanh toán</Button>} />
            <CardBody>
              <div className="spread" style={{ marginBottom: 14 }}>
                <span>Đã trả <strong className="num">{formatVnd(order.paidVnd)}</strong>{order.priceVnd !== null ? <> / {formatVnd(order.priceVnd)}</> : null}{!order.official ? <span className="tiny muted"> (theo giá ước tính)</span> : null}</span>
                <Badge tone={order.paymentState === "paid" ? "success" : order.paymentState === "unpaid" ? undefined : "warning"}>{PAY_STATE[order.paymentState]}</Badge>
              </div>
              {owed !== null && owed > 0 && order.official ? <p className="small">Còn thiếu <strong className="num">{formatVnd(owed)}</strong>.</p> : null}
              {owed !== null && owed < 0 ? <p className="small">Khách trả dư <strong className="num">{formatVnd(-owed)}</strong>. Hoàn ngoài hệ thống rồi ghi điều chỉnh.</p> : null}
              {order.payments.length === 0 ? (
                <EmptyState icon="credit-card" title="Chưa có khoản thanh toán">Ghi sai thì thêm điều chỉnh.</EmptyState>
              ) : (
                <ul className="plain-list">
                  {order.payments.map((p) => (
                    <li key={p.id} className="spread">
                      <span>
                        <strong className="num">{formatVnd(p.amountVnd)}</strong>{" "}
                        <span className="muted small">· {p.kind === "adjustment" ? "Điều chỉnh" : "Thu"} · {p.method}{p.reference ? ` · ${p.reference}` : ""}{p.reason ? ` · ${p.reason}` : ""}</span>
                      </span>
                      <span className="small muted">{formatDateTime(p.at)} · {p.by}</span>
                    </li>
                  ))}
                </ul>
              )}
              {order.payments.length > 0 ? <Button size="sm" variant="ghost" icon="edit" onClick={() => { setPayKind("adjustment"); openModal("pay"); }}>Ghi điều chỉnh</Button> : null}
            </CardBody>
          </Card>

          <Card>
            <CardHead title="Điều kiện để đánh dấu Đã gửi" icon="truck" as="h3" />
            <CardBody>
              <ul className="plain-list">
                {order.dispatchChecks.map(([t, ok]) => (
                  <li key={t} className="row">
                    <span className={`check-dot ${ok ? "is-ok" : ""}`}><Icon name={ok ? "check" : "x"} size={14} /></span>
                    <span className={ok ? "" : "muted"}>{t}</span>
                    <span className="sr-only">{ok ? "Đạt" : "Chưa đạt"}</span>
                  </li>
                ))}
              </ul>
              {order.carrier ? (
                <div style={{ marginTop: 16 }}>
                  <KeyValue rows={[["Hãng vận chuyển", order.carrier], ["Mã vận đơn", <span key="t" className="mono">{order.tracking}</span>], ...(order.times.dispatched ? ([["Gửi lúc", formatDateTime(order.times.dispatched)]] as [string, string][]) : [])]} />
                </div>
              ) : null}
              <p className="small muted" style={{ marginTop: 12 }}>Gửi đi ở <Link href={`/wh/orders/${order.code}`}>màn hình kho</Link>.</p>
            </CardBody>
          </Card>
        </div>
      ),
    },
    {
      id: "incidents",
      label: `Sự cố (${order.incidents.filter((i) => i.status === "open").length})`,
      icon: "alert",
      content: (
        <Card>
          <CardHead title="Sự cố" icon="alert" as="h3" action={!closed ? <Button size="sm" variant="outline" icon="alert" onClick={() => openModal("incident")}>Mở sự cố</Button> : undefined} />
          <CardBody>
            {order.incidents.length === 0 ? (
              <EmptyState icon="check-circle" title="Không có sự cố">Sự cố của đơn sẽ hiện ở đây.</EmptyState>
            ) : (
              <ul className="plain-list stack">
                {order.incidents.map((i) => (
                  <li key={i.id} className="review">
                    <div className="spread">
                      <span><strong>{i.typeVi}</strong> {i.blocking ? <Badge tone="danger">Chặn</Badge> : <Badge>Không chặn</Badge>}</span>
                      <Badge tone={i.status === "open" ? "warning" : "success"}>{i.status === "open" ? "Đang mở" : "Đã đóng"}</Badge>
                    </div>
                    <p className="small">{i.reason}</p>
                    <p className="tiny muted">Mở bởi {i.openedBy ?? "hệ thống"} · {formatDateTime(i.openedAt)}{i.closedAt ? ` · Đóng bởi ${i.closedBy} · ${formatDateTime(i.closedAt)}: ${i.resolution}` : ""}</p>
                    <div className="row-wrap">
                      {i.status === "open" ? (
                        <Button size="sm" icon="check" onClick={() => { setText(""); setIncAction({ id: i.id, kind: "close" }); }}>Đóng sự cố</Button>
                      ) : (
                        <Button size="sm" variant="ghost" icon="refresh" onClick={() => { setText(""); setIncAction({ id: i.id, kind: "reopen" }); }}>Mở lại</Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      ),
    },
    {
      id: "history",
      label: "Lịch sử",
      icon: "clock",
      content: (
        <Card>
          <CardBody>
            <Timeline
              items={history.map((h, i, arr) => ({
                title: `${ACTION_VI[h.action] ?? h.action}${h.outcome === "failure" ? " (thất bại)" : ""}`,
                time: `${formatDateTime(h.at)} · ${h.actor}${h.outcome === "failure" && typeof h.detail?.reason === "string" ? ` · ${h.detail.reason}` : ""}`,
                state: h.outcome === "failure" ? "problem" : i === arr.length - 1 ? "current" : "done",
              }))}
            />
            <p className="tiny muted" style={{ marginTop: 14 }}>Nhật ký không sửa, không xóa được.</p>
          </CardBody>
        </Card>
      ),
    },
  ];

  return (
    <div className="stack-lg">
      <div>
        <div className="breadcrumb">
          <Link href="/admin/orders">Đơn hàng</Link> <Icon name="chevron-right" size={14} /> <span className="mono">{order.code}</span>
        </div>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div className="row-wrap">
            <h1 className="mono">{order.code}</h1>
            <StatusBadge label={order.label} large />
            {order.hasProblem ? <StatusBadge label="problem" /> : null}
          </div>
          <div className="row-wrap">
            <ButtonLink href={`/wh/orders/${order.code}`} variant="outline" icon="warehouse">Mở ở kho</ButtonLink>
            {order.stage === "processed" ? <Button variant="outline" icon="refresh" onClick={() => openModal("reopen")}>Mở lại xử lý</Button> : null}
            {order.stage === "dispatched" ? <Button icon="check-circle" onClick={() => openModal("complete")}>Hoàn tất đơn</Button> : null}
            <Button variant="outline" icon="x-circle" onClick={() => openModal("cancel")} disabled={closed}>Hủy đơn</Button>
          </div>
        </div>
      </div>

      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {order.stage === "cancelled" ? <Alert tone="warning" title="Đơn đã hủy">{order.cancelReason}</Alert> : null}
      {order.incidents.some((i) => i.status === "open" && i.blocking) ? (
        <Alert tone="danger" title="Có sự cố chặn đang mở">Đóng sự cố ở tab Sự cố để chốt, gửi.</Alert>
      ) : null}
      {order.quoteState === "awaiting_confirmation" ? (
        <Alert tone="warning" title="Đang chờ khách xác nhận giá">Khách xác nhận trên trang tra cứu.</Alert>
      ) : null}
      {order.quoteState === "confirmed" && !order.confirmationVerifiedAt ? (
        <Alert tone="info" title="Khách đã xác nhận giá online" action={<Button size="sm" icon="check" loading={busy} onClick={() => run(() => verifyConfirmationAction(order.code), () => setNotice("Đã xác minh xác nhận của khách."))}>Đã xác minh</Button>}>
          Liên hệ khách xác minh trước khi nhận tiền.
        </Alert>
      ) : null}

      <Tabs label="Chi tiết đơn" items={tabs} />

      <Modal
        open={modal === "pay"}
        onClose={() => setModal(null)}
        title={payKind === "payment" ? "Ghi nhận thanh toán" : "Ghi điều chỉnh thanh toán"}
        confirmLabel="Ghi nhận"
        confirmDisabled={busy || !amount.trim() || Number(amount) === 0 || (payKind === "adjustment" && !text.trim())}
        onConfirm={() => {
          void run(() => paymentAction(order.code, { amountVnd: Number(amount.replace(/[.\s]/g, "")), method, reference: ref, kind: payKind, reason: text }), () => { setModal(null); setNotice("Đã ghi nhận."); });
        }}
      >
        <div className="stack">
          <Input label={payKind === "payment" ? "Số tiền (VND)" : "Số tiền điều chỉnh (VND, số âm để trừ)"} inputMode="numeric" affix="₫" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <Select label="Phương thức" value={method} onChange={(e) => setMethod(e.target.value)}>
            {paymentMethods.map((m) => <option key={m}>{m}</option>)}
          </Select>
          <Input label="Mã tham chiếu" value={ref} onChange={(e) => setRef(e.target.value)} />
          {payKind === "adjustment" ? <Textarea label="Lý do điều chỉnh" value={text} onChange={(e) => setText(e.target.value)} /> : null}
          <p className="tiny muted">Không sửa được; sai thì ghi điều chỉnh.</p>
        </div>
      </Modal>

      <Modal
        open={modal === "cancel"}
        onClose={() => setModal(null)}
        title="Hủy đơn hàng?"
        confirmLabel="Hủy đơn"
        danger
        confirmDisabled={busy || !text.trim()}
        onConfirm={() => void run(() => cancelAction(order.code, text), () => setModal(null))}
      >
        <p>Đơn <strong className="mono">{order.code}</strong> sẽ chuyển sang Đã hủy.</p>
        <Textarea label="Lý do hủy" value={text} onChange={(e) => setText(e.target.value)} />
      </Modal>

      <Modal
        open={modal === "reopen"}
        onClose={() => setModal(null)}
        title="Mở lại xử lý kho?"
        confirmLabel="Mở lại"
        confirmDisabled={busy || !text.trim()}
        onConfirm={() => void run(() => reopenAction(order.code, text), () => setModal(null))}
      >
        <p>Đơn về Đang kiểm &amp; đóng gói; xác nhận giá của khách bị hủy.</p>
        <Textarea label="Lý do" value={text} onChange={(e) => setText(e.target.value)} />
      </Modal>

      <Modal
        open={modal === "complete"}
        onClose={() => setModal(null)}
        title="Hoàn tất đơn?"
        confirmLabel="Hoàn tất"
        confirmDisabled={busy}
        onConfirm={() => void run(() => completeAction(order.code), () => setModal(null))}
      >
        <p>Đánh dấu đơn đã giao xong.</p>
      </Modal>

      <Modal
        open={modal === "incident"}
        onClose={() => setModal(null)}
        title="Mở sự cố"
        confirmLabel="Mở sự cố"
        danger
        confirmDisabled={busy || !text.trim()}
        onConfirm={() => void run(() => openIncidentAction(order.code, incType, text), () => setModal(null))}
      >
        <div className="stack">
          <Select label="Loại sự cố" value={incType} onChange={(e) => setIncType(e.target.value)}>
            {Object.entries(INCIDENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v.vi}{v.blocking ? " (chặn gửi)" : ""}</option>)}
          </Select>
          <Textarea label="Mô tả" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </Modal>

      <Modal
        open={incAction !== null}
        onClose={() => setIncAction(null)}
        title={incAction?.kind === "close" ? "Đóng sự cố" : "Mở lại sự cố"}
        confirmLabel={incAction?.kind === "close" ? "Đóng sự cố" : "Mở lại"}
        confirmDisabled={busy || !text.trim()}
        onConfirm={() => {
          if (!incAction) return;
          const a = incAction;
          void run(() => (a.kind === "close" ? closeIncidentAction(order.code, a.id, text) : reopenIncidentAction(order.code, a.id, text)), () => setIncAction(null));
        }}
      >
        <Textarea label={incAction?.kind === "close" ? "Cách giải quyết" : "Lý do mở lại"} value={text} onChange={(e) => setText(e.target.value)} />
      </Modal>

      <Modal
        open={delMedia !== null}
        onClose={() => setDelMedia(null)}
        title="Xóa ảnh/video?"
        confirmLabel="Xóa"
        danger
        confirmDisabled={busy || !text.trim()}
        onConfirm={() => {
          if (!delMedia) return;
          const id = delMedia;
          void run(() => deleteMediaAction(id, text), () => setDelMedia(null));
        }}
      >
        <p>Tệp bị ẩn, không tính vào video bắt buộc.</p>
        <Textarea label="Lý do xóa" value={text} onChange={(e) => setText(e.target.value)} />
      </Modal>
    </div>
  );
}
