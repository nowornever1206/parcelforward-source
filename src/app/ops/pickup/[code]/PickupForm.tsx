"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cPickup } from "@/app/actions/c";
import { QuickIncidentReport } from "@/components/c/QuickIncidentReport";
import { ScanBox } from "@/components/c/ScanBox";
import { ActionBar, Alert, Button, Card, CardBody, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { QUEUED_MESSAGE, queuedResult, sendOrQueue } from "@/lib/c/offlineQueue";
import { playScanFeedback } from "@/lib/c/scanFeedback";

// The customer's side of the handover is the pickup code shown on the customer's own phone (QR).
// The driver scans that QR (or types the 6 digits) and scans each parcel label.
export function PickupForm({ code, parcels, after = "/ops" }: { code: string; parcels: string[]; after?: string }) {
  const router = useRouter();
  const { busy, error, setError, notice, setNotice, run } = useServerAction();
  const [pin, setPin] = useState("");
  // Unit 03: a PIN scanned on /ops/scan arrives through sessionStorage (never ?pin=), used once.
  useEffect(() => {
    const key = `pf_pin:/ops/pickup/${encodeURIComponent(code)}`;
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (saved) setPin(saved); // eslint-disable-line react-hooks/set-state-in-effect -- browser storage exists only after mount
  }, [code]);
  const [got, setGot] = useState<string[]>([]);
  const missing = parcels.filter((p) => !got.includes(p));
  const pct = parcels.length > 0 ? Math.round((got.length / parcels.length) * 100) : 0;

  function onScan(v: string) {
    const s = v.trim().toUpperCase();
    if (s.startsWith("PK:")) { playScanFeedback("ok"); setPin(s.split(":")[2] ?? ""); return; }
    if (!parcels.includes(s)) { playScanFeedback("error"); setError(`${s} không thuộc đơn này.`); return; }
    playScanFeedback("ok");
    setError(null);
    setGot((g) => (g.includes(s) ? g : [...g, s]));
  }

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="warning">{notice}</Alert> : null}
      <Card>
        <CardBody>
          <div className="stack">
            <Input label="Mã nhận hàng (6 số trên điện thoại khách)" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} />
            <ScanBox label="Quét tem kiện" placeholder="Quét tem từng kiện" onScan={onScan} />
            {parcels.length > 0 ? (
              <div className="stack-sm">
                <div className="spread small">
                  <span>Tiến độ nhận kiện</span>
                  <strong>{got.length}/{parcels.length} kiện ({pct}%)</strong>
                </div>
                <div className={`progress${got.length >= parcels.length ? " is-done" : ""}`} aria-hidden="true">
                  <span style={{ width: `${pct}%` }} />
                </div>
              </div>
            ) : null}
            <ul className="plain-list stack-sm" data-testid="pickup-list">
              {parcels.map((p) => (
                <li key={p} className="spread">
                  <span className="mono">{p}</span>
                  {got.includes(p) ? <span style={{ color: "var(--c-success)" }}>✓ đã quét</span> : <span style={{ color: "var(--c-danger-text)" }}>chưa quét</span>}
                </li>
              ))}
            </ul>
            {missing.length && got.length ? <Alert tone="warning">Còn thiếu {missing.length} kiện. Xác nhận thiếu sẽ chặn đơn và báo quản lý.</Alert> : null}
            <ActionBar>
            <Button
              size="lg"
              icon="check"
              loading={busy}
              disabled={!got.length || !pin.trim()}
              onClick={() => run(
                () => queuedResult(sendOrQueue({ kind: "pickup", orderCode: code, pin: pin.trim(), parcels: got }, (opId) => cPickup(code, pin, got, opId, new Date().toISOString()))),
                // Queued: stay here (the next page cannot load offline); the sync bar sends it when the network is back.
                (d) => (d.queued ? setNotice(QUEUED_MESSAGE) : router.push(after)),
              )}
            >
              {missing.length ? `Xác nhận nhận ${got.length}/${parcels.length} kiện (thiếu)` : `Xác nhận đã nhận đủ ${parcels.length} kiện`}
            </Button>
            </ActionBar>
          </div>
        </CardBody>
      </Card>
      <QuickIncidentReport subjects={[{ value: `order:${code}`, label: `Đơn ${code}` }]} title="Báo sự cố khi lấy hàng (ảnh bắt buộc)" compact />
    </div>
  );
}
