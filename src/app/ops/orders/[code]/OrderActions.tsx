"use client";

import Link from "next/link";
import { useState } from "react";
import {
  cCancelOrder, cClaimOrderPic, cCustomerPayment, cQuoteOrder, cEditOrder, cRecordCod, cRegenerateLink, cReportIncident, cUnbindOrderAccount, cResolveBlock, cStartCheck, cSubmitCheck, cTransferOrderAgency,
} from "@/app/actions/c";
import { Icon } from "@/components/icons/Icon";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { Alert, Button, Card, CardBody, CardHead, Input, Select, Tabs, Textarea } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { usePressId } from "@/components/usePressId";
import { INCIDENT_TYPE } from "@/lib/c/labels";
import type { EllieCost } from "@/server/pricing/calc";

type Props = {
  order: {
    code: string; status: string; version: number; locked: boolean; blind: boolean; codVnd: number; feeVnd: number | null;
    receiver?: { name: string; phone: string; province: string; address: string }; payer: string | null; deliveryMode: string | null;
    checked: { parcels: number; items: number; weightKg: number } | null;
    incidents: { id: number; label: string }[];
    canCancel?: boolean;
    canClaimPic?: boolean;
    canTransfer?: boolean;
    canQuote?: boolean;
    canDropoff?: boolean;
    quoteFeeVnd?: number | null;
    inspectPhotos?: number;
  };
  role: string;
  transferTargets?: { id: number; name: string }[];
  /** Plan 10 P2/P3: Ellie's cost for an international order (reference for the quote). */
  ellie?: { cost: EllieCost | null; reason: string | null; note: string | null } | null;
};

// Fields with a fixed set of values: the manager picks a Vietnamese label, the raw value is sent.
const EDIT_CHOICES: Record<string, [string, string][]> = {
  payer: [["sender", "Người gửi trả"], ["receiver", "Người nhận trả"]],
  delivery_mode: [["door", "Giao tận nơi"], ["depot", "Nhận tại bãi"]],
};

export function OrderActions({ order: o, role, transferTargets = [], ellie = null }: Props) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  // A link to the next screen, shown only with the notice it was made for.
  const [next, setNext] = useState<{ for: string; href: string; label: string } | null>(null);
  const [count, setCount] = useState({ parcels: "", items: "", kg: "" });
  const [resolve, setResolve] = useState({ mode: "approve" as "approve" | "incident", reason: "", incidentId: String(o.incidents[0]?.id ?? "") });
  const [edit, setEdit] = useState({ field: "receiver_phone", value: "", reason: "" });
  const [inc, setInc] = useState({ type: "damaged", note: "", mediaId: "" });
  const [pay, setPay] = useState({ amount: "", method: "Tiền mặt", note: "" });
  const [cod, setCod] = useState("");
  // One id per money entry: a retried press after a lost reply is not written twice.
  const [payId, renewPayId] = usePressId([o.code, pay.amount, pay.method, pay.note]);
  const [codId, renewCodId] = usePressId([o.code, cod]);
  const [cancelReason, setCancelReason] = useState("");
  const [transfer, setTransfer] = useState({ toAgencyId: String(transferTargets[0]?.id ?? ""), reason: "" });
  const [link, setLink] = useState<string | null>(null);
  const [quote, setQuote] = useState({ fee: o.quoteFeeVnd != null ? String(o.quoteFeeVnd) : "", note: "" });
  const [inspect, setInspect] = useState(o.inspectPhotos ?? 0);
  const inspectCount = Math.max(inspect, o.inspectPhotos ?? 0);
  const manager = role === "manager" || role === "admin";
  const warehouse = role === "staff" || role === "manager";

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}{next && next.for === notice ? <> <Link href={next.href}>{next.label}</Link></> : null}</Alert> : null}

      {o.canClaimPic ? (
        <div className="review row-wrap" style={{ justifyContent: "space-between" }}>
          <span className="small">Bạn sẽ chịu trách nhiệm các kiện của đơn này.</span>
          <Button variant="secondary" icon="scan" loading={busy} onClick={() => run(() => cClaimOrderPic(o.code), () => setNotice("Đã nhận phụ trách đơn tại kho."))}>
            Nhận phụ trách đơn
          </Button>
        </div>
      ) : null}

      {o.canQuote ? (
        <Card>
          <CardHead title="Báo giá cho khách" icon="tag" as="h2" />
          <CardBody>
            <div className="stack">
              <p className="small muted">Khách đồng ý trên link thì mới nhận hàng được.</p>
              {ellie?.cost ? (
                <Alert tone={ellie.cost.warnings.length ? "warning" : "info"} title={`Giá vốn tham khảo: ${ellie.cost.vnd.toLocaleString("vi-VN")} ₫`}>
                  <span data-testid="ellie-cost">{ellie.cost.tableTitle} · {ellie.cost.columnLabel} · dòng {ellie.cost.row} ({ellie.cost.billableKg} kg). {ellie.note ?? ""}</span>
                  {[...ellie.cost.notes, ...ellie.cost.warnings].map((t) => <span key={t} className="tiny" style={{ display: "block" }}>{t}</span>)}
                  {Number(quote.fee.replace(/[.\s]/g, "")) > 0 && Number(quote.fee.replace(/[.\s]/g, "")) < ellie.cost.vnd ? <strong className="small" style={{ display: "block" }}>Giá báo đang thấp hơn giá vốn.</strong> : null}
                </Alert>
              ) : ellie?.reason ? <Alert tone="info" title="Giá vốn">{ellie.reason}</Alert> : null}
              <div className="grid-2">
                <Input label="Cước báo giá (VND)" inputMode="numeric" value={quote.fee} onChange={(e) => setQuote({ ...quote, fee: e.target.value })} />
                <Input label="Ghi chú cho khách (tùy chọn)" value={quote.note} onChange={(e) => setQuote({ ...quote, note: e.target.value })} />
              </div>
              <div>
                <Button icon="check" loading={busy} onClick={() => run(() => cQuoteOrder(o.code, { feeVnd: Number(quote.fee.replace(/[.\s]/g, "")), note: quote.note }), () => setNotice("Đã gửi báo giá. Chờ khách xác nhận trên link."))}>Gửi báo giá</Button>
              </div>
            </div>
          </CardBody>
        </Card>
      ) : null}

      {o.canDropoff ? (
        <Card>
          <CardHead title="Khách tự mang hàng tới" icon="inbox" as="h2" />
          <CardBody>
            <p className="small muted" style={{ marginBottom: 12 }}>Quét QR của khách → quét tem từng kiện.</p>
            <a className="btn btn-primary" href={`/ops/pickup/${o.code}`}><Icon name="scan" size={18} />Nhận hàng tại quầy</a>
          </CardBody>
        </Card>
      ) : null}

      {warehouse && o.status === "received" ? (
        <Card>
          <CardHead title="Kiểm hàng" icon="search" as="h2" />
          <CardBody>
            <p className="small muted" style={{ marginBottom: 12 }}><Icon name="lock" size={14} /> Khóa sửa đơn. Bạn không thấy số khách khai.</p>
            <Button icon="search" loading={busy} onClick={() => run(() => cStartCheck(o.code))}>Bắt đầu kiểm</Button>
          </CardBody>
        </Card>
      ) : null}

      {warehouse && o.status === "checking" ? (
        <Card>
          <CardHead title="Nhập kết quả đếm (kiểm mù)" icon="clipboard" as="h2" />
          <CardBody>
            <div className="stack">
              <div className="grid-4 parcel-grid">
                <Input label="Số kiện đếm được" inputMode="numeric" value={count.parcels} onChange={(e) => setCount({ ...count, parcels: e.target.value })} />
                <Input label="Số món đếm được" inputMode="numeric" value={count.items} onChange={(e) => setCount({ ...count, items: e.target.value })} />
                <Input label="Cân thực (kg)" inputMode="decimal" value={count.kg} onChange={(e) => setCount({ ...count, kg: e.target.value })} />
              </div>
              <PhotoUpload url={`/api/c-media?owner=${encodeURIComponent(`order:${o.code}`)}&purpose=inspect`} label="Chụp ảnh hàng đã mở kiểm" testId="inspect-photo" onUploaded={() => setInspect((n) => Math.max(n, o.inspectPhotos ?? 0) + 1)} />
              <span className="tiny muted" data-testid="inspect-count">Đã chụp {inspectCount} ảnh kiểm (cần ít nhất 1).</span>
              <div>
                <Button icon="check" loading={busy} disabled={inspectCount < 1} onClick={() => run(() => cSubmitCheck(o.code, { parcels: Number(count.parcels), items: Number(count.items), weightKg: Number(count.kg.replace(",", ".")) }), (d) => { const text = d.blocked ? `Lệch ${d.diffs.join("; ")}. Đơn bị chặn, đã báo quản lý.` : d.weightWarning ? "Khớp số lượng. Cân lệch nhiều: đã cảnh báo quản lý." : "Khớp. Đơn sẵn sàng đóng thùng."; setNotice(text); setNext(d.blocked ? null : { for: text, href: "/ops/boxes", label: "Đi tới Thùng để đóng thùng →" }); })}>Lưu kết quả kiểm</Button>
              </div>
            </div>
          </CardBody>
        </Card>
      ) : null}

      {manager && o.status === "blocked" ? (
        <Card>
          <CardHead title="Gỡ chặn (quản lý)" icon="shield" as="h2" />
          <CardBody>
            <div className="stack">
              <Select label="Cách gỡ" value={resolve.mode} onChange={(e) => setResolve({ ...resolve, mode: e.target.value as "approve" | "incident" })}>
                <option value="approve">Xác nhận điều chỉnh (dùng số kho đếm)</option>
                <option value="incident" disabled={!o.incidents.length}>Theo phiếu sự cố đã lập</option>
              </Select>
              {resolve.mode === "incident" ? (
                <Select label="Phiếu sự cố" value={resolve.incidentId} onChange={(e) => setResolve({ ...resolve, incidentId: e.target.value })}>
                  {o.incidents.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
                </Select>
              ) : null}
              <Textarea label="Lý do (bắt buộc)" value={resolve.reason} onChange={(e) => setResolve({ ...resolve, reason: e.target.value })} />
              <div><Button icon="check" loading={busy} onClick={() => run(() => cResolveBlock(o.code, { mode: resolve.mode, reason: resolve.reason, incidentId: Number(resolve.incidentId) }), () => setNotice("Đã gỡ chặn."))}>Gỡ chặn</Button></div>
            </div>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHead title="Thao tác khác" icon="list" as="h2" />
        <CardBody>
          <Tabs
            label="Thao tác khác"
            items={[
              { id: "incident", label: "Báo sự cố", icon: "alert" as const, content: (
                <div className="stack">
              <Select label="Loại" value={inc.type} onChange={(e) => setInc({ ...inc, type: e.target.value })}>
                {["damaged", "missing", "wrong", "other"].map((t) => <option key={t} value={t}>{INCIDENT_TYPE[t]}</option>)}
              </Select>
              <Textarea label="Mô tả" value={inc.note} onChange={(e) => setInc({ ...inc, note: e.target.value })} />
              <PhotoUpload url={`/api/c-media?owner=${encodeURIComponent(`order:${o.code}`)}&purpose=incident`} label="Chụp ảnh thực tế (bắt buộc)" testId="incident-photo" onUploaded={(id) => setInc((s) => ({ ...s, mediaId: id }))} />
              <div><Button variant="danger" icon="alert" loading={busy} disabled={!inc.mediaId || !inc.note.trim()} onClick={() => run(() => cReportIncident({ subject: `order:${o.code}`, type: inc.type, note: inc.note, mediaId: inc.mediaId }), () => { setInc({ type: "damaged", note: "", mediaId: "" }); setNotice("Đã lập phiếu sự cố, gắn người đang giữ hàng."); })}>Gửi báo sự cố</Button></div>
            </div>
              ) },
              ...(manager ? [
                { id: "edit", label: "Sửa", icon: "edit" as const, content: (
                  <div className="stack">
                <Select label="Trường" value={edit.field} onChange={(e) => setEdit({ ...edit, field: e.target.value, value: "" })}>
                  <option value="receiver_name">Tên người nhận</option>
                  <option value="receiver_phone">SĐT người nhận</option>
                  <option value="receiver_province">Tỉnh/thành nhận</option>
                  <option value="receiver_address">Địa chỉ nhận</option>
                  <option value="cod_vnd">Tiền thu hộ</option>
                  <option value="fee_vnd">Phí đại lý thu khách</option>
                  <option value="payer">Người trả cước</option>
                  <option value="delivery_mode">Cách giao</option>
                  {o.checked ? <option value="checked_parcels">Số kiện kho kiểm</option> : null}
                  {o.checked ? <option value="checked_items">Số món kho kiểm</option> : null}
                  {o.checked ? <option value="checked_weight_kg">Cân kho kiểm</option> : null}
                </Select>
                {EDIT_CHOICES[edit.field] ? (
                  <Select label="Giá trị mới" value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })}>
                    <option value="">Chọn…</option>
                    {EDIT_CHOICES[edit.field].map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </Select>
                ) : (
                  <Input label="Giá trị mới" value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} />
                )}
                <Textarea label="Lý do (bắt buộc)" value={edit.reason} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} />
                <div><Button icon="check" loading={busy} onClick={() => run(() => cEditOrder(o.code, o.version, { [edit.field]: edit.value }, edit.reason), () => { setEdit({ ...edit, value: "", reason: "" }); setNotice("Đã sửa, ghi nhật ký giá trị cũ → mới."); })}>Lưu thay đổi</Button></div>
              </div>
                ) },
                { id: "money", label: "Tiền", icon: "credit-card" as const, content: (
                  <div className="grid-2">
                    <div className="stack">
                <div className="grid-2">
                  <Input label="Số tiền (VND)" inputMode="numeric" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
                  <Input label="Hình thức" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })} />
                </div>
                <Input label="Ghi chú" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} />
                <div><Button variant="secondary" icon="check" loading={busy} onClick={() => run(() => cCustomerPayment(o.code, { amountVnd: Number(pay.amount.replace(/[.\s]/g, "")), method: pay.method, note: pay.note }, payId), () => { setPay({ ...pay, amount: "", note: "" }); renewPayId(); setNotice("Đã ghi thu."); })}>Ghi thu</Button></div>
              </div>
                    <div className="stack">
                <Input label="Số tiền trả khách (VND)" inputMode="numeric" value={cod} onChange={(e) => setCod(e.target.value)} />
                <div><Button variant="secondary" icon="check" loading={busy} onClick={() => run(() => cRecordCod(o.code, "paid_to_customer", Number(cod.replace(/[.\s]/g, "")), "", codId), () => { setCod(""); renewCodId(); setNotice("Đã ghi trả thu hộ cho khách."); })}>Ghi đã trả khách</Button></div>
                <p className="tiny muted">Chỉ phần chủ đã chuyển cho đại lý.</p>
              </div>
                  </div>
                ) },
              ] : []),
              ...(o.canTransfer && transferTargets.length > 0 ? [{ id: "transfer", label: "Điều chuyển", icon: "arrow-right" as const, content: (
                <div className="stack">
              <p className="small muted">Đại lý gốc vẫn được giữ để tính hoa hồng.</p>
              <Select label="Đại lý nhận xử lý" value={transfer.toAgencyId} onChange={(e) => setTransfer({ ...transfer, toAgencyId: e.target.value })}>
                {transferTargets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
              <Textarea label="Lý do điều chuyển (bắt buộc)" value={transfer.reason} onChange={(e) => setTransfer({ ...transfer, reason: e.target.value })} />
              <div>
                <Button icon="arrow-right" loading={busy} disabled={!transfer.reason.trim() || !transfer.toAgencyId} onClick={() => run(() => cTransferOrderAgency(o.code, Number(transfer.toAgencyId), transfer.reason), (d) => { setTransfer({ ...transfer, reason: "" }); setNotice(`Đã điều chuyển sang ĐL ${d.toAgencyCode} (giữ gốc ĐL ${d.originAgencyCode}).`); })}>
                  Điều chuyển đại lý
                </Button>
              </div>
            </div>
              ) }] : []),
              ...(o.canCancel ? [{ id: "cancel", label: "Hủy đơn", icon: "x-circle" as const, content: (
                <div className="stack">
              <Textarea label="Lý do hủy (bắt buộc)" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
              <div><Button variant="danger" icon="x-circle" loading={busy} disabled={!cancelReason.trim()} onClick={() => run(() => cCancelOrder(o.code, cancelReason), () => { setCancelReason(""); setNotice("Đã hủy đơn."); })}>Hủy đơn</Button></div>
            </div>
              ) }] : []),
            ]}
          />
        </CardBody>
      </Card>

      {!o.locked && (role === "admin" || (role !== "driver" && o.status === "draft")) ? (
        <div className="row-wrap">
          <Button variant="outline" size="sm" loading={busy} onClick={() => run(() => cRegenerateLink(o.code), (d) => setLink(`${window.location.origin}/k/${d.token}`))}>Tạo link khai báo mới</Button>
          {link ? <code className="small mono" data-testid="customer-link" style={{ wordBreak: "break-all" }}>{link}</code> : null}
        </div>
      ) : !o.locked && o.status !== "cancelled" && (role === "manager" || role === "staff") ? (
        <p className="tiny muted">Khách đã khai: chỉ chủ hệ thống tạo lại được link khai báo cho khách.</p>
      ) : null}
      {role === "admin" ? (
        <div className="row-wrap">
          <Button
            variant="ghost"
            size="sm"
            loading={busy}
            onClick={() => window.confirm("Gỡ tài khoản Google đang giữ đơn này? Tài khoản Google tiếp theo mở link sẽ giữ đơn.") && run(() => cUnbindOrderAccount(o.code))}
          >
            Gỡ tài khoản Google khỏi đơn
          </Button>
        </div>
      ) : null}
    </div>
  );
}
