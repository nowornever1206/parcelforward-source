"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { cCancelHandover, cConfirmHandover, cReceiveItem } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { QuickIncidentReport } from "@/components/c/QuickIncidentReport";
import { ScanBox } from "@/components/c/ScanBox";
import { ActionBar, Alert, Button, Card, CardBody, CardHead, Checkbox, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import {
  QUEUED_MESSAGE,
  getOfflineQueueServerSnapshot,
  listOfflineQueue,
  queuedResult,
  sendOrQueue,
  sendOrQueueWithPhoto,
  subscribeOfflineQueue,
} from "@/lib/c/offlineQueue";
import { playScanFeedback } from "@/lib/c/scanFeedback";

type Item = {
  key: string;
  label: string;
  received: boolean;
  detail: string | null;
  arrivalSealNo: string | null;
  ordersList?: { code: string; parcels: number }[];
  totalParcels?: number;
  agencyLabel?: string | null;
  bagCode?: string | null;
};
type H = { id: number; kind: string; status: string; canReceive: boolean; canCancel?: boolean; tripCode?: string | null; items: Item[] };

const CONFIRMED = "Đã xác nhận bàn giao.";
// Unit 06: a wrong seal holds the box (held.ts); say what that means for the goods and who already knows.
const heldText = (code: string) =>
  `Số niêm phong thùng ${code} không khớp lúc gửi: thùng bị giữ. Không mở, không giao hàng trong thùng, để riêng. Đã lập sự cố và báo chủ hệ thống cùng đại lý gửi; chủ hệ thống sẽ quyết định và báo lại.`;

// Receiver side: scan each item. Missing ones trigger a red alert banner naming the exact missing box,
// its agency and contained orders (for internal roles; hidden from partner for Blind Shipping).
export function ReceivePanel({ handover, partner = false }: { handover: H; partner?: boolean }) {
  const { busy, error, setError, notice, setNotice, run, refresh } = useServerAction();
  // Rows received by a scan on this screen: marked in place instead of reloading the page (unit 02).
  const [got, setGot] = useState<Set<string>>(() => new Set());
  const h = { ...handover, items: handover.items.map((i) => (got.has(i.key) ? { ...i, received: true } : i)) };
  // A scan answer that names one row marks it; anything else (a master bag, a queued scan) reloads the page.
  const markReceived = (key: string) => (h.items.some((i) => i.key === key) ? setGot((s) => new Set(s).add(key)) : refresh());
  const [allowMissing, setAllowMissing] = useState(false);
  const [arrival, setArrival] = useState<{ code: string; sealNo: string; mediaId: string; photo?: File | null }>({ code: "", sealNo: "", mediaId: "" });
  const arrivalUrl = `/api/c-media?owner=${encodeURIComponent(`box:${arrival.code}`)}&purpose=seal_arrival`;
  const queue = useSyncExternalStore(
    subscribeOfflineQueue,
    () => listOfflineQueue(),
    getOfflineQueueServerSnapshot,
  );
  const queuedCodes = new Set(
    queue
      .filter((q): q is Extract<typeof q, { kind: "handover_receive" }> => q.kind === "handover_receive" && q.handoverId === h.id)
      .map((q) => q.code),
  );
  const missing = h.items.filter((i) => !i.received);
  // Scans waiting on this phone count as done for the confirm button; the server re-checks at replay.
  const notScanned = missing.filter((i) => !queuedCodes.has(i.key));
  const confirmQueued = queue.some((q) => q.kind === "handover_confirm" && q.handoverId === h.id);
  const receivedCount = h.items.length - missing.length;
  const pct = h.items.length > 0 ? Math.round((receivedCount / h.items.length) * 100) : 0;
  const needsSeal = h.kind === "trip_partner";
  const isBoxHandover = h.kind === "agency_trip" || h.kind === "trip_partner";
  // Where the receiver goes after confirming: goods in the warehouse wait to be checked; boxes follow the trip.
  const next = partner
    ? null
    : h.kind === "driver_agency" || h.kind === "customer_agency"
      ? { href: "/ops/orders?status=received", label: "Xem đơn chờ kiểm →" }
      : isBoxHandover && h.tripCode
        ? { href: `/ops/trips/${encodeURIComponent(h.tripCode)}`, label: `Xem chuyến ${h.tripCode} →` }
        : null;

  const incidentSubjects = h.items.map((i) => ({
    value: isBoxHandover ? `box:${i.key}` : `order:${i.key.replace(/-P\d+$/, "")}`,
    label: isBoxHandover ? `Thùng ${i.label}` : `Đơn ${i.key.replace(/-P\d+$/, "")} (${i.key})`,
  })).filter((opt, idx, arr) => arr.findIndex((x) => x.value === opt.value) === idx);

  function scan(code: string) {
    const c = code.trim().toUpperCase();
    if (needsSeal) {
      playScanFeedback("ok");
      setArrival({ code: c, sealNo: "", mediaId: "" });
      setError(null);
      return;
    }
    void run(() => queuedResult(sendOrQueue({ kind: "handover_receive", handoverId: h.id, code: c }, (opId) => cReceiveItem(h.id, c, undefined, opId, new Date().toISOString()))), (d) => {
      playScanFeedback("ok");
      setNotice(d.queued ? `${QUEUED_MESSAGE} (${c})` : `Đã nhận ${c}`);
      if (!d.queued && d.data) markReceived(d.data.subject);
    }, false).then((ok) => {
      if (!ok) playScanFeedback("error");
    });
  }

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}{notice === CONFIRMED && next ? <> <Link href={next.href}>{next.label}</Link></> : null}</Alert> : null}

      {missing.length > 0 && (h.status === "pending" || h.status === "confirmed") ? (
        <Alert tone="danger" title={h.status === "confirmed" ? `Cảnh báo thiếu ${missing.length} mục đã chốt nhận thiếu` : `Chưa quét đủ: còn thiếu ${missing.length} mục`}>
          <ul className="plain-list small stack-sm" style={{ marginTop: 6 }}>
            {missing.map((m) => (
              <li key={m.key}>
                <strong className="mono">{m.label}</strong>
                {!partner && m.detail ? <span> — {m.detail}</span> : null}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {h.canReceive ? (
        <Card>
          <CardHead title="Quét để nhận" icon="scan" as="h2" />
          <CardBody>
            <div className="stack">
              <ScanBox label="Mã cần nhận" placeholder={needsSeal ? "Quét mã thùng" : "Quét từng mã"} onScan={scan} busy={busy} />
              {needsSeal && arrival.code ? (
                <div className="review stack-sm">
                  <strong>Thùng {arrival.code}: kiểm niêm phong trước khi mở</strong>
                  <Input label="Số niêm phong trên thùng" value={arrival.sealNo} onChange={(e) => setArrival({ ...arrival, sealNo: e.target.value })} />
                  <PhotoUpload key={arrival.code} url={arrivalUrl} label="Chụp ảnh niêm phong đầu đến" testId="arrival-photo" onUploaded={(id) => setArrival((s) => ({ ...s, mediaId: id, photo: null }))} onOffline={(f) => setArrival((s) => ({ ...s, mediaId: "", photo: f }))} />
                  <div><Button icon="check" loading={busy} disabled={!arrival.sealNo.trim() || (!arrival.mediaId && !arrival.photo)} onClick={() => run(
                    () => queuedResult(sendOrQueueWithPhoto(
                      { kind: "handover_receive", handoverId: h.id, code: arrival.code, sealNo: arrival.sealNo, ...(arrival.mediaId ? { mediaId: arrival.mediaId } : {}) },
                      !arrival.mediaId && arrival.photo ? { file: arrival.photo, name: arrival.photo.name, url: arrivalUrl } : null,
                      (opId) => cReceiveItem(h.id, arrival.code, { sealNo: arrival.sealNo, mediaId: arrival.mediaId }, opId, new Date().toISOString()),
                    )),
                    (d) => {
                      if (d.queued || !d.data) setNotice(`${QUEUED_MESSAGE} (${arrival.code})`);
                      else if (d.data.held) setError(heldText(arrival.code));
                      else setNotice(`Đã nhận thùng ${arrival.code}`);
                      setArrival({ code: "", sealNo: "", mediaId: "" });
                      if (!d.queued && d.data) markReceived(d.data.subject);
                    }, false)}>Nhận thùng này</Button></div>
                </div>
              ) : null}
            </div>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHead title={`Danh sách (${receivedCount}/${h.items.length} đã nhận)`} icon="list" as="h2" />
        <CardBody>
          <div className="stack">
            {h.items.length > 0 ? (
              <div className="stack-sm">
                <div className="spread small">
                  <span>Tiến độ quét</span>
                  <strong>{receivedCount}/{h.items.length} mục ({pct}%)</strong>
                </div>
                <div className={`progress${receivedCount >= h.items.length ? " is-done" : ""}`} aria-hidden="true">
                  <span style={{ width: `${pct}%` }} />
                </div>
              </div>
            ) : null}
            <ul className="plain-list stack-sm" data-testid="handover-items">
              {h.items.map((i) => {
                const isMissing = !i.received && (h.status === "pending" || h.status === "confirmed");
                return (
                  <li key={i.key} className="stack-sm" style={{ color: isMissing ? "var(--c-danger-text)" : undefined, paddingBottom: 6, borderBottom: "1px solid var(--c-border)" }}>
                    <div className="spread" style={{ gap: 8 }}>
                      <span>
                        <span className="mono strong">{i.label}</span>
                        {i.bagCode && !partner ? <span className="tiny"> · Bao tổng {i.bagCode}</span> : null}
                        {i.detail ? <span className="small" style={{ opacity: isMissing ? 0.95 : 0.72 }}> · {i.detail}</span> : null}
                        {i.arrivalSealNo ? <span className="small"> · seal đến {i.arrivalSealNo}</span> : null}
                      </span>
                      <span className="small strong">{i.received ? "✓ đã nhận" : queuedCodes.has(i.key) ? "⏱ chờ đồng bộ" : "✗ chưa nhận"}</span>
                    </div>
                    {!partner && i.ordersList && i.ordersList.length > 0 ? (
                      <div className="tiny" style={{ paddingLeft: 8, opacity: isMissing ? 0.95 : 0.78 }}>
                        Đối chiếu bên trong ({i.ordersList.length} đơn / {i.totalParcels ?? 0} kiện):{" "}
                        {i.ordersList.map((o) => `${o.code} (${o.parcels} kiện)`).join(" · ")}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        </CardBody>
      </Card>

      {h.canReceive ? (
        <div className="stack-sm">
          {notScanned.length ? (
            <Checkbox checked={allowMissing} onChange={(e) => setAllowMissing(e.target.checked)}>
              Xác nhận nhận thiếu {notScanned.length} mục (mục thiếu vẫn thuộc bên giao và tự lập sự cố)
            </Checkbox>
          ) : null}
          <ActionBar>
            <Button size="lg" icon="check" loading={busy} disabled={confirmQueued || (notScanned.length > 0 && !allowMissing)} onClick={() => run(
              () => queuedResult(sendOrQueue({ kind: "handover_confirm", handoverId: h.id, allowMissing }, (opId) => cConfirmHandover(h.id, allowMissing, undefined, opId, new Date().toISOString()))),
              (d) => { if (!d.queued) playScanFeedback("ok"); setNotice(d.queued ? QUEUED_MESSAGE : CONFIRMED); },
            )}>
              Xác nhận bàn giao
            </Button>
          </ActionBar>
        </div>
      ) : null}
      {!partner && h.canCancel && !h.canReceive ? (
        <div><Button variant="ghost" icon="x" loading={busy} onClick={() => run(() => cCancelHandover(h.id), () => setNotice("Đã hủy phiếu."))}>Hủy phiếu bàn giao</Button></div>
      ) : null}

      <QuickIncidentReport subjects={incidentSubjects} title="Báo sự cố bàn giao (ảnh bắt buộc)" compact />
    </div>
  );
}
