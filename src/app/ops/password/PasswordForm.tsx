"use client";

import { useState } from "react";
import { cChangeOwnPassword } from "@/app/actions/cAdmin";
import { Alert, Button, Card, CardBody, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

export function PasswordForm() {
  const { busy, error, notice, setNotice, setError, run } = useServerAction();
  const [f, setF] = useState({ current: "", next: "", again: "" });
  const submit = () => {
    if (!f.current) { setError("Nhập mật khẩu hiện tại."); return; }
    if (f.next.trim().length < 10) { setError("Mật khẩu mới cần ít nhất 10 ký tự."); return; }
    if (f.next !== f.again) { setError("Hai lần nhập mật khẩu mới không khớp."); return; }
    void run(() => cChangeOwnPassword(f.current, f.next), () => {
      setF({ current: "", next: "", again: "" });
      setNotice("Đã đổi mật khẩu. Các thiết bị khác đã được đăng xuất.");
    });
  };
  return (
    <Card>
      <CardBody>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <Input label="Mật khẩu hiện tại" type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} />
          <Input label="Mật khẩu mới (≥ 10 ký tự)" type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} />
          <Input label="Nhập lại mật khẩu mới" type="password" autoComplete="new-password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} />
          <div><Button type="submit" icon="lock" loading={busy}>Đổi mật khẩu</Button></div>
        </form>
      </CardBody>
    </Card>
  );
}
