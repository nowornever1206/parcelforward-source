"use client";

import { useState } from "react";
import { cPrivacyErase, cPrivacyExport, cPrivacyFind } from "@/app/actions/cPrivacy";
import { Alert, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

type Row = { code: string; status: string; createdAt: string; senderName: string; erasable: boolean };

export function PrivacyTool() {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [phone, setPhone] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [confirm, setConfirm] = useState(false);

  const find = () => run(() => cPrivacyFind(phone), (r) => { setRows(r); setConfirm(false); });
  const download = () => run(() => cPrivacyExport(phone), (json) => {
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `du-lieu-${phone.replace(/\D/g, "")}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice("Đã tải tệp dữ liệu.");
  });
  const erase = () => run(() => cPrivacyErase(phone), (r) => {
    setConfirm(false);
    setNotice(`Đã xóa dữ liệu ${r.erased.length} đơn, ${r.files} tệp ảnh/video.${r.pending.length ? ` Chưa xóa ${r.pending.length} đơn đang xử lý: ${r.pending.map((p) => p.code).join(", ")}.` : ""}${r.evidenceHeld.length ? ` Ảnh/video của ${r.evidenceHeld.length} đơn đang có sự cố (${r.evidenceHeld.join(", ")}) được giữ làm bằng chứng tới khi sự cố đóng đủ thời hạn, rồi tự xóa.` : ""}`);
    setRows(null);
  });

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <Card>
        <CardBody>
          <form className="row-wrap" onSubmit={(e) => { e.preventDefault(); find(); }}>
            <Input label="Số điện thoại người gửi" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <Button type="submit" icon="search" loading={busy}>Tìm</Button>
          </form>
        </CardBody>
      </Card>
      {rows ? (
        <Card>
          <CardHead title={`${rows.length} đơn`} icon="list" as="h2" />
          <CardBody>
            {rows.length ? (
              <ul className="stack-sm" data-testid="privacy-orders">
                {rows.map((r) => (
                  <li key={r.code}>
                    <strong>{r.code}</strong> · {r.status} · {r.senderName || "—"} {r.erasable ? "" : <span className="small muted">(đang xử lý, chưa xóa được)</span>}
                  </li>
                ))}
              </ul>
            ) : <p className="muted">Không có đơn nào với số này.</p>}
            {rows.length ? (
              <div className="row-wrap">
                <Button variant="ghost" icon="download" loading={busy} onClick={download}>Tải dữ liệu (JSON)</Button>
                {confirm ? (
                  <>
                    <Button variant="danger" icon="trash" loading={busy} onClick={erase}>Xác nhận xóa, không hoàn tác được</Button>
                    <Button variant="ghost" icon="x" onClick={() => setConfirm(false)}>Thôi</Button>
                  </>
                ) : (
                  <Button variant="danger" icon="trash" disabled={!rows.some((r) => r.erasable)} onClick={() => setConfirm(true)}>Xóa dữ liệu</Button>
                )}
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
