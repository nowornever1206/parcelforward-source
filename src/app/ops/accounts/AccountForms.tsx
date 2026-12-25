"use client";

import { useState } from "react";
import { cCreateAccount, cCreateAgency } from "@/app/actions/c";
import { cResetPassword, cSetAccountActive } from "@/app/actions/cAdmin";
import { cResetTotp } from "@/app/actions/twostep";
import { Alert, Button, Card, CardBody, CardHead, Input, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { ROLE_VI } from "@/lib/c/labels";

export function AccountForms({ agencies, owner }: { agencies: { id: number; name: string }[]; owner: boolean }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [ag, setAg] = useState({ code: "", name: "" });
  const [acc, setAcc] = useState({ email: "", name: "", role: "staff", agencyId: String(agencies[0]?.id ?? ""), password: "" });
  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <div className="grid-2">
        {owner ? <Card>
          <CardHead title="Thêm đại lý" icon="warehouse" as="h2" />
          <CardBody>
            <div className="stack">
              <Input label="Mã (2–3 chữ số, VD: 01, 105)" value={ag.code} onChange={(e) => setAg({ ...ag, code: e.target.value })} maxLength={3} />
              <Input label="Tên đại lý" value={ag.name} onChange={(e) => setAg({ ...ag, name: e.target.value })} />
              <div><Button icon="plus" loading={busy} onClick={() => run(() => cCreateAgency(ag.code, ag.name), () => { setAg({ code: "", name: "" }); setNotice("Đã thêm đại lý."); })}>Thêm đại lý</Button></div>
            </div>
          </CardBody>
        </Card> : null}
        <Card>
          <CardHead title="Thêm tài khoản" icon="user" as="h2" />
          <CardBody>
            <div className="stack">
              <Input label="Họ tên" value={acc.name} onChange={(e) => setAcc({ ...acc, name: e.target.value })} />
              <Input label="Email đăng nhập" type="email" value={acc.email} onChange={(e) => setAcc({ ...acc, email: e.target.value })} />
              <Select label="Vai trò" value={acc.role} onChange={(e) => setAcc({ ...acc, role: e.target.value })}>
                {(owner ? ["manager", "staff", "driver", "partner", "admin"] : ["staff", "driver"]).map((r) => <option key={r} value={r}>{ROLE_VI[r]}</option>)}
              </Select>
              {owner && ["manager", "staff", "driver"].includes(acc.role) ? (
                <Select label="Đại lý" value={acc.agencyId} onChange={(e) => setAcc({ ...acc, agencyId: e.target.value })}>
                  {acc.role === "driver" ? <option value="">Không thuộc đại lý (tài xế xe gom)</option> : null}
                  {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </Select>
              ) : null}
              <Input label="Mật khẩu ban đầu (≥ 10 ký tự)" type="password" autoComplete="new-password" value={acc.password} onChange={(e) => setAcc({ ...acc, password: e.target.value })} />
              <div><Button icon="plus" loading={busy} onClick={() => run(() => cCreateAccount({ email: acc.email, name: acc.name, role: acc.role, agencyId: acc.agencyId ? Number(acc.agencyId) : null, password: acc.password }), () => { setAcc({ ...acc, email: "", name: "", password: "" }); setNotice("Đã tạo tài khoản."); })}>Tạo tài khoản</Button></div>
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

// Owner controls on one account: reset the password, lock / unlock (H3.5).
// Unit 10a: an owner account's password and two-step sign-in are reset only on the server (create-owner --reset).
export function AccountControls({ id, name, active, self, owner }: { id: number; name: string; active: boolean; self: boolean; owner?: boolean }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [pw, setPw] = useState("");
  return (
    <div className="stack-sm">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        {owner ? <p className="tiny muted">Chủ hệ thống: chỉ đặt lại trên máy chủ.</p> : <>
        <Input label={`Mật khẩu mới cho ${name}`} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        <Button size="sm" variant="secondary" icon="lock" loading={busy} onClick={() => run(() => cResetPassword(id, pw), () => { setPw(""); setNotice("Đã đặt lại mật khẩu."); })}>Đặt lại mật khẩu {name}</Button>
        </>}
        {self || owner ? null : (
          <Button size="sm" variant="outline" icon="shield" loading={busy} onClick={() => run(() => cResetTotp(id), () => setNotice(`Đã tắt mã xác thực đăng nhập của ${name}.`))}>
            Tắt mã xác thực đăng nhập
          </Button>
        )}
        {self ? null : active
          ? <Button size="sm" variant="danger" icon="lock" loading={busy} onClick={() => run(() => cSetAccountActive(id, false))}>Khóa {name}</Button>
          : <Button size="sm" icon="check" loading={busy} onClick={() => run(() => cSetAccountActive(id, true))}>Mở khóa {name}</Button>}
      </div>
    </div>
  );
}
