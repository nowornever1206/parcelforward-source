"use client";

import { useState } from "react";
import { cAddBoxToMasterBag, cRemoveBoxFromMasterBag, cSealMasterBag } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { ScanBox } from "@/components/c/ScanBox";
import { Alert, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { QUEUED_MESSAGE, queuedResult, sendOrQueue, sendOrQueueWithPhoto } from "@/lib/c/offlineQueue";
import { playScanFeedback } from "@/lib/c/scanFeedback";

export function BagActions({
  bag,
}: {
  bag: { code: string; canEdit: boolean; boxes: { code: string; extCode: string; orders: number; parcels: number }[] };
}) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [sealNo, setSealNo] = useState("");
  const [mediaId, setMediaId] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const sealUrl = `/api/c-media?owner=${encodeURIComponent(`bag:${bag.code}`)}&purpose=seal_departure`;

  if (!bag.canEdit) return null;

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}

      <Card>
        <CardHead title="Quét thùng đã niêm phong vào bao tổng" icon="scan" as="h2" />
        <CardBody>
          <div className="stack">
            <ScanBox
              label="Mã thùng (nội bộ hoặc mã ngoài)"
              placeholder="Quét mã thùng cùng tuyến đã niêm phong..."
              busy={busy}
              onScan={(code) => {
                const c = code.trim().toUpperCase();
                void run(
                  () => queuedResult(sendOrQueue({ kind: "bag_add", bagCode: bag.code, boxCode: c }, (opId) => cAddBoxToMasterBag(bag.code, c, opId, new Date().toISOString()))),
                  (d) => { playScanFeedback("ok"); setNotice(d.queued ? `${QUEUED_MESSAGE} (${c})` : `Đã đưa thùng ${d.data?.boxCode ?? c} vào bao tổng.`); },
                ).then((ok) => { if (!ok) playScanFeedback("error"); });
              }}
            />
            {bag.boxes.length > 0 ? (
              <ul className="plain-list small stack-sm">
                {bag.boxes.map((b) => (
                  <li key={b.code} className="spread" style={{ gap: 8 }}>
                    <span><strong className="mono">{b.code}</strong> ({b.extCode}) · {b.orders} đơn / {b.parcels} kiện</span>
                    <Button variant="ghost" icon="minus" loading={busy} onClick={() => run(() => cRemoveBoxFromMasterBag(bag.code, b.code), () => setNotice(`Đã lấy thùng ${b.code} ra.`))}>
                      Bỏ ra
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHead title="Chốt dây niêm phong bao tổng" icon="lock" as="h2" />
        <CardBody>
          <div className="stack">
            <Input label="Số dây niêm phong bao tổng (Seal)" value={sealNo} onChange={(e) => setSealNo(e.target.value)} placeholder="VD: BAG-SEAL-001" />
            <PhotoUpload
              url={sealUrl}
              label="Chụp ảnh dây niêm phong bao tổng"
              onUploaded={(id) => { setMediaId(id); setPhoto(null); }}
              onOffline={(f) => { setMediaId(""); setPhoto(f); }}
            />
            <div>
              <Button
                icon="lock"
                loading={busy}
                disabled={!sealNo.trim() || (!mediaId && !photo) || bag.boxes.length === 0}
                onClick={() => run(
                  () => queuedResult(sendOrQueueWithPhoto(
                    { kind: "bag_seal", bagCode: bag.code, sealNo, ...(mediaId ? { mediaId } : {}) },
                    !mediaId && photo ? { file: photo, name: photo.name, url: sealUrl } : null,
                    (opId) => cSealMasterBag(bag.code, sealNo, mediaId, opId, new Date().toISOString()),
                  )),
                  (d) => setNotice(d.queued || !d.data ? QUEUED_MESSAGE : `Đã niêm phong bao tổng ${d.data.code} (${d.data.boxes} thùng).`),
                )}
              >
                Niêm phong bao tổng ({bag.boxes.length} thùng)
              </Button>
            </div>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
