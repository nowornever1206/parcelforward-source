"use client";

import { useState } from "react";
import { cConfirmTotp, cDisableTotp, cStartTotp } from "@/app/actions/twostep";
import { Alert, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

// Plan 11 (R7): turn two-step sign-in on (scan the QR in an authenticator app, then type one code) or off.
export function TwoStep({ enabled }: { enabled: boolean }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  return (
    <Card>
      <CardHead title="Xác thực 2 bước" icon="shield" as="h2" />
      <CardBody>
        <div className="stack" data-testid="two-step">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          {enabled ? (
            <>
              <p className="small">Đang <strong>bật</strong>. Đổi điện thoại: tắt rồi bật lại ngay.</p>
              <Input label="Mã hiện tại để tắt" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
              <div><Button variant="outline" icon="x" loading={busy} onClick={() => run(() => cDisableTotp(code), () => { setCode(""); setNotice("Đã tắt xác thực 2 bước."); })}>Tắt xác thực 2 bước</Button></div>
            </>
          ) : setup ? (
            <>
              <p className="small">1. Quét QR bằng app xác thực (Google/Microsoft Authenticator).</p>
              <div className="qr" style={{ maxWidth: 220 }} dangerouslySetInnerHTML={{ __html: setup.qr }} />
              <p className="tiny muted">Không quét được thì nhập khóa: <span className="mono" data-testid="totp-secret">{setup.secret}</span></p>
              <p className="small">2. Nhập mã 6 số ứng dụng đang hiện.</p>
              <Input label="Mã 6 số" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
              <div><Button icon="check" loading={busy} onClick={() => run(() => cConfirmTotp(code), () => { setSetup(null); setCode(""); setNotice("Đã bật xác thực 2 bước. Lần đăng nhập sau sẽ hỏi mã."); })}>Xác nhận và bật</Button></div>
            </>
          ) : (
            <>
              <p className="small">Đang <strong>tắt</strong>.</p>
              <div><Button icon="shield" loading={busy} onClick={() => run(() => cStartTotp(), (d) => setSetup(d))}>Bật xác thực 2 bước</Button></div>
            </>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
