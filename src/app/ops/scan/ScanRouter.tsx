"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { cClaimOrderPic, cScan } from "@/app/actions/c";
import { ScanBox } from "@/components/c/ScanBox";
import { Alert } from "@/components/ui";
import { playScanFeedback } from "@/lib/c/scanFeedback";

export function ScanRouter({ canScanToOwn = false }: { canScanToOwn?: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<"lookup" | "claim">("lookup");
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [claimed, setClaimed] = useState<{ orderCode: string; toPic: string }[]>([]);
  const [busy, setBusy] = useState(false);

  async function go(code: string) {
    setBusy(true);
    setErr(null);
    setNotice(null);
    if (mode === "claim" && canScanToOwn) {
      const r = await cClaimOrderPic(code);
      setBusy(false);
      if (r.ok) {
        playScanFeedback("ok");
        setNotice(`Đã nhận phụ trách đơn ${r.data.orderCode}.`);
        setClaimed((prev) => [r.data, ...prev.filter((x) => x.orderCode !== r.data.orderCode)].slice(0, 20));
      } else {
        playScanFeedback("error");
        setErr(r.error);
      }
      return;
    }
    const r = await cScan(code);
    setBusy(false);
    if (r.ok) {
      playScanFeedback("ok");
      // Unit 03: the pickup PIN goes to the next page through this tab's storage, not the URL.
      if (r.data.pin) sessionStorage.setItem(`pf_pin:${r.data.href}`, r.data.pin);
      router.push(r.data.href);
    } else {
      playScanFeedback("error");
      setErr(r.error);
    }
  }

  return (
    <div className="card card-pad stack">
      {canScanToOwn ? (
        <div className="chips" role="group" aria-label="Chế độ quét mã">
          <button type="button" className="chip" aria-pressed={mode === "lookup"} onClick={() => { setMode("lookup"); setErr(null); setNotice(null); }}>
            Mở nhanh theo mã
          </button>
          <button type="button" className="chip" aria-pressed={mode === "claim"} onClick={() => { setMode("claim"); setErr(null); setNotice(null); }}>
            Quét để nhận phụ trách đơn
          </button>
        </div>
      ) : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <ScanBox
        label="Mã cần quét"
        placeholder={mode === "claim" ? "Quét mã đơn hoặc tem kiện để nhận phụ trách kho" : undefined}
        onScan={go}
        busy={busy}
        autoFocus
      />
      {mode === "claim" && claimed.length > 0 ? (
        <ul className="plain-list stack-sm">
          {claimed.map((c) => (
            <li key={c.orderCode} className="spread">
              <Link href={`/ops/orders/${c.orderCode}`} className="mono strong">{c.orderCode}</Link>
              <span className="small muted">Người phụ trách: {c.toPic}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
