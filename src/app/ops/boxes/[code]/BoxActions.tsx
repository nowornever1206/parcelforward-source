"use client";

import Link from "next/link";
import { useState } from "react";
import { cAddToBox, cMeasureBox, cReleaseHeldBox, cRemoveFromBox, cReportIncident, cSealBox } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { ScanBox } from "@/components/c/ScanBox";
import { MediaCapture } from "@/components/media/MediaCapture";
import { ActionBar, Alert, Badge, Button, Card, CardBody, CardHead, Input, Select, Textarea } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { boxBillableKg, INCIDENT_TYPE } from "@/lib/c/labels";
import { QUEUED_MESSAGE, queuedResult, sendOrQueue, sendOrQueueWithPhoto } from "@/lib/c/offlineQueue";
import { playScanFeedback } from "@/lib/c/scanFeedback";
import { calcVolumetricPreview } from "@/lib/vnProvinces";

type Box = { code: string; status: string; canEdit: boolean; canRelease?: boolean; heldReason?: string | null; measured: boolean; routeDivisor?: number; items: { order: string; parcels: number }[] };

const SEALED = "Đã niêm phong.";

export function BoxActions({ box: b, maxVideoSeconds, staffName }: { box: Box; maxVideoSeconds: number; staffName: string }) {
  const { busy, error, notice, setNotice, run, refresh } = useServerAction();
  const [parcels, setParcels] = useState("1");
  const [m, setM] = useState({ kg: "", l: "", w: "", h: "" });
  const [seal, setSeal] = useState<{ no: string; mediaId: string; photo: File | null }>({ no: "", mediaId: "", photo: null });
  const [inc, setInc] = useState<{ type: string; note: string; mediaId: string; photo: File | null }>({ type: "damaged", note: "", mediaId: "", photo: null });
  const sealUrl = `/api/c-media?owner=${encodeURIComponent(`box:${b.code}`)}&purpose=seal_departure`;
  const incUrl = `/api/c-media?owner=${encodeURIComponent(`box:${b.code}`)}&purpose=incident`;
  const [release, setRelease] = useState("");
  const num = (s: string) => Number(s.replace(",", "."));
  const divisor = b.routeDivisor ?? 5000;
  const kgVal = num(m.kg);
  const lVal = num(m.l);
  const wVal = num(m.w);
  const hVal = num(m.h);
  const hasDims = [kgVal, lVal, wVal, hVal].every((v) => Number.isFinite(v) && v > 0);
  const preview = hasDims ? calcVolumetricPreview(kgVal, lVal, wVal, hVal, divisor) : null;
  const previewBillable = hasDims ? boxBillableKg(kgVal, lVal, wVal, hVal, divisor) : null;

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}{notice === SEALED ? <> <Link href="/ops/handovers/new">Tạo phiếu bàn giao lên xe gom →</Link></> : null}</Alert> : null}
      {b.heldReason ? <Alert tone="danger">{b.heldReason} Đơn trong thùng bị chặn chờ chủ hệ thống.</Alert> : null}
      {b.canRelease ? (
        <Card>
          <CardHead title="Xác nhận thùng bị giữ" icon="shield" as="h2" />
          <CardBody>
            <div className="stack">
              <Textarea label="Lý do xác nhận (bắt buộc)" value={release} onChange={(e) => setRelease(e.target.value)} />
              <div><Button icon="check" loading={busy} disabled={!release.trim()} onClick={() => run(() => cReleaseHeldBox(b.code, release), () => { setRelease(""); setNotice("Đã xác nhận thùng, gỡ chặn đơn."); })}>Xác nhận thùng</Button></div>
            </div>
          </CardBody>
        </Card>
      ) : null}
      {b.canEdit ? (
        <>
          <Card>
            <CardHead title="Bỏ đơn vào thùng" icon="scan" as="h2" />
            <CardBody>
              <div className="stack">
                <div className="grid-4 parcel-grid">
                  <Input label="Số kiện bỏ vào" inputMode="numeric" value={parcels} onChange={(e) => setParcels(e.target.value)} />
                </div>
                <ScanBox
                  label="Mã đơn hoặc tem kiện"
                  placeholder="Quét mã đơn / tem kiện"
                  busy={busy}
                  onScan={(code) => {
                    const c = code.trim().toUpperCase();
                    const k = Number(parcels) || 1;
                    void run(() => queuedResult(sendOrQueue({ kind: "box_add", boxCode: b.code, orderOrParcelCode: c, parcels: k }, (opId) => cAddToBox(b.code, c, k, opId, new Date().toISOString()))), ({ queued }) => {
                      playScanFeedback("ok");
                      setNotice(queued ? `${QUEUED_MESSAGE} (${c})` : `Đã thêm ${k} kiện của ${c.replace(/-P\d+$/i, "")}`);
                    }).then((ok) => {
                      if (!ok) playScanFeedback("error");
                    });
                  }}
                />
                {b.items.length ? (
                  <ul className="plain-list small stack-sm">
                    {b.items.map((i) => (
                      <li key={i.order} className="spread"><span className="mono">{i.order} · {i.parcels} kiện</span><Button size="sm" variant="ghost" icon="minus" onClick={() => run(() => cRemoveFromBox(b.code, i.order))}>Bỏ ra</Button></li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead title="Cân đo thùng" icon="ruler" as="h2" />
            <CardBody>
              <div className="stack">
                <div className="grid-4 parcel-grid">
                  <Input label="Cân (kg)" inputMode="decimal" value={m.kg} onChange={(e) => setM({ ...m, kg: e.target.value })} />
                  <Input label="Dài (cm)" inputMode="decimal" value={m.l} onChange={(e) => setM({ ...m, l: e.target.value })} />
                  <Input label="Rộng (cm)" inputMode="decimal" value={m.w} onChange={(e) => setM({ ...m, w: e.target.value })} />
                  <Input label="Cao (cm)" inputMode="decimal" value={m.h} onChange={(e) => setM({ ...m, h: e.target.value })} />
                </div>
                {preview && previewBillable !== null ? (
                  <div className="calc-line" data-testid="volumetric-preview">
                    <span>Cân thực: <strong>{kgVal} kg</strong></span>
                    <span>Thể tích (÷{divisor}): <strong>{preview.volKg} kg</strong></span>
                    <span>→ Cân tính cước: <strong>{previewBillable} kg</strong></span>
                    {preview.isVolumetric ? <Badge tone="warning">Hàng cồng kềnh (tính theo thể tích)</Badge> : null}
                  </div>
                ) : null}
                <div><Button variant="secondary" icon="check" loading={busy} onClick={() => run(() => cMeasureBox(b.code, { kg: num(m.kg), l: num(m.l), w: num(m.w), h: num(m.h) }), () => setNotice("Đã lưu cân đo."))}>Lưu cân đo</Button></div>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHead title="Video đóng thùng" icon="video" as="h2" />
            <CardBody>
              <MediaCapture orderCode={b.code} step="pack" maxVideoSeconds={maxVideoSeconds} stamp={{ orderCode: b.code, staffName }} uploadUrl={`/api/c-media?owner=${encodeURIComponent(`box:${b.code}`)}&purpose=pack`} onUploaded={() => refresh()} />
            </CardBody>
          </Card>

          <Card>
            <CardHead title="Niêm phong (bắt buộc ảnh trước khi lên xe)" icon="lock" as="h2" />
            <CardBody>
              <div className="stack">
                {!b.measured ? <Alert tone="info">Cân đo thùng trước.</Alert> : null}
                <Input label="Số niêm phong (seal)" value={seal.no} onChange={(e) => setSeal({ ...seal, no: e.target.value })} />
                <PhotoUpload url={sealUrl} label="Chụp thùng đã dán niêm phong (thấy tem + mã thùng)" testId="seal-photo" onUploaded={(id) => setSeal((s) => ({ ...s, mediaId: id, photo: null }))} onOffline={(f) => setSeal((s) => ({ ...s, mediaId: "", photo: f }))} />
                <ActionBar><Button size="lg" icon="check" loading={busy} disabled={!seal.no.trim() || (!seal.mediaId && !seal.photo)} onClick={() => run(
                  () => queuedResult(sendOrQueueWithPhoto(
                    { kind: "box_seal", boxCode: b.code, sealNo: seal.no, ...(seal.mediaId ? { mediaId: seal.mediaId } : {}) },
                    !seal.mediaId && seal.photo ? { file: seal.photo, name: seal.photo.name, url: sealUrl } : null,
                    (opId) => cSealBox(b.code, seal.no, seal.mediaId, opId, new Date().toISOString()),
                  )),
                  (d) => { if (!d.queued) playScanFeedback("ok"); setNotice(d.queued ? QUEUED_MESSAGE : SEALED); },
                )}>Niêm phong thùng</Button></ActionBar>
              </div>
            </CardBody>
          </Card>
        </>
      ) : null}

      <Card>
        <CardHead title="Báo sự cố thùng" icon="alert" as="h2" />
        <CardBody>
          <div className="stack">
            <Select label="Loại" value={inc.type} onChange={(e) => setInc({ ...inc, type: e.target.value })}>
              {["damaged", "missing", "wrong", "other"].map((t) => <option key={t} value={t}>{INCIDENT_TYPE[t]}</option>)}
            </Select>
            <Textarea label="Mô tả" value={inc.note} onChange={(e) => setInc({ ...inc, note: e.target.value })} />
            <PhotoUpload url={incUrl} label="Chụp ảnh thực tế (bắt buộc)" onUploaded={(id) => setInc((s) => ({ ...s, mediaId: id, photo: null }))} onOffline={(f) => setInc((s) => ({ ...s, mediaId: "", photo: f }))} />
            <div><Button variant="danger" icon="alert" loading={busy} disabled={(!inc.mediaId && !inc.photo) || !inc.note.trim()} onClick={() => run(
              () => queuedResult(sendOrQueueWithPhoto(
                { kind: "incident", subject: `box:${b.code}`, incidentType: inc.type, note: inc.note, ...(inc.mediaId ? { mediaId: inc.mediaId } : {}) },
                !inc.mediaId && inc.photo ? { file: inc.photo, name: inc.photo.name, url: incUrl } : null,
                (opId) => cReportIncident({ subject: `box:${b.code}`, type: inc.type, note: inc.note, mediaId: inc.mediaId }, opId, new Date().toISOString()),
              )),
              (d) => { setInc({ type: "damaged", note: "", mediaId: "", photo: null }); setNotice(d.queued ? QUEUED_MESSAGE : "Đã lập sự cố."); },
            )}>Gửi báo sự cố</Button></div>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
