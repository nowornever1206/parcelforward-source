"use client";

import { useState } from "react";
import { cVerifyLinkDevice } from "@/app/actions/c";
import { Alert, Button, Card, CardBody, CardHead, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

// Shown when the link is opened on a browser that did not send the declaration (see src/server/c/linkDevice.ts).
export function VerifyDevice({ token }: { token: string }) {
  const { busy, error, run } = useServerAction();
  const [phone, setPhone] = useState("");
  return (
    <Card>
      <CardHead title="Xác nhận để xem và sửa khai báo" icon="lock" as="h2" />
      <CardBody>
        <form
          className="stack"
          data-testid="verify-device"
          onSubmit={(e) => { e.preventDefault(); void run(() => cVerifyLinkDevice(token, phone)); }}
        >
<p className="small">Đơn đã khai trên máy khác. Nhập SĐT người nhận để mở.</p>
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <Input label="Số điện thoại người nhận" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} required />
          <Button type="submit" icon="check" loading={busy}>Xác nhận</Button>
        </form>
      </CardBody>
    </Card>
  );
}
