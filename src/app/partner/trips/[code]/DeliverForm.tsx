"use client";

import { useState } from "react";
import { cDeliver, cRefuse } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { Alert, Button, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

export function DeliverForm({ order, codVnd, freightVnd = 0 }: { order: string; codVnd: number; freightVnd?: number }) {
  const { busy, error, run } = useServerAction();
  const [collected, setCollected] = useState(String(codVnd));
  const [freight, setFreight] = useState(String(freightVnd));
  const [note, setNote] = useState("");
  const [mediaId, setMediaId] = useState("");
  return (
    <div className="stack-sm">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <div className="grid-2">
        <Input label="Tiền thu hộ đã thu (VND)" inputMode="numeric" value={collected} onChange={(e) => setCollected(e.target.value)} />
        {freightVnd > 0 ? <Input label="Cước người nhận trả đã thu (VND)" hint="Ghi riêng, không gộp vào tiền thu hộ." inputMode="numeric" value={freight} onChange={(e) => setFreight(e.target.value)} /> : null}
        <Input label="Ghi chú (bắt buộc nếu thu khác hoặc từ chối)" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <PhotoUpload url={`/api/c-media?owner=${encodeURIComponent(`order:${order}`)}&purpose=delivery`} label="Ảnh giao hàng / từ chối" onUploaded={setMediaId} />
      <div className="row-wrap">
        <Button icon="check" loading={busy} onClick={() => run(() => cDeliver(order, Number(collected.replace(/[.\s]/g, "")), note, mediaId || undefined, freightVnd > 0 ? Number(freight.replace(/[.\s]/g, "")) : undefined))}>Đã giao người nhận</Button>
        <Button variant="danger" icon="x-circle" loading={busy} disabled={!mediaId || !note.trim()} onClick={() => run(() => cRefuse(order, note, mediaId))}>Người nhận từ chối</Button>
      </div>
    </div>
  );
}
