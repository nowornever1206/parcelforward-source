"use client";

import { useState } from "react";
import { cHandToEllie } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { Alert, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

// Plan 11: the courier hands the trip to Ellie (no Ellie account): photo of Ellie's receipt + Ellie's
// tracking number per order. The customer then sees the tracking number on the link and on /track.
export function HandToEllie({ code, firstBox, orders }: { code: string; firstBox: string; orders: string[] }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [mediaId, setMediaId] = useState("");
  const [tr, setTr] = useState<Record<string, string>>({});
  return (
    <Card>
      <CardHead title="Giao hãng" icon="plane" as="h2" />
      <CardBody>
        <div className="stack" data-testid="hand-to-ellie">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <p className="small muted">Chụp phiếu nhận, nhập mã vận đơn từng đơn.</p>
          <PhotoUpload url={`/api/c-media?owner=${encodeURIComponent(`box:${firstBox}`)}&purpose=ellie_receipt`} label="Chụp phiếu nhận hàng của hãng" testId="ellie-receipt" onUploaded={setMediaId} />
          {orders.map((o) => (
            <Input key={o} label={`Mã vận đơn · đơn ${o}`} value={tr[o] ?? ""} onChange={(e) => setTr({ ...tr, [o]: e.target.value })} autoCapitalize="characters" />
          ))}
          <div>
            <Button icon="check" loading={busy} disabled={!mediaId} onClick={() => run(() => cHandToEllie(code, { mediaId, trackings: tr }), () => setNotice("Đã ghi giao hãng. Đơn chuyển sang \"Đã giao hãng\"."))}>
              Xác nhận đã giao hãng ({orders.length} đơn)
            </Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
