"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { forgetOfflinePins } from "@/lib/c/offlineQueue";
import type { FormEvent } from "react";
import { loginAction } from "@/app/actions/auth";
import { Icon } from "@/components/icons/Icon";
import { Alert, Button, Checkbox, Input } from "@/components/ui";

const LAST_EMAIL_KEY = "pf_last_email";
const LAST_EMAIL_EVENT = "pf-last-email-changed";

function subscribeLastEmail(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(LAST_EMAIL_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(LAST_EMAIL_EVENT, cb);
  };
}
function readLastEmail(): string {
  try {
    return window.localStorage.getItem(LAST_EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

// One shared sign-in form for staff and admin (N-11); the server tells us the role and we route by it.
// Supports browser password managers (name + autoComplete), remembers last email when opted in (never plaintext password!),
// and defaults "Ghi nhớ đăng nhập" to unchecked (opt-in safe on shared warehouse devices).
export function LoginForm({ compact }: { compact?: boolean }) {
  // A session can end without the logout button (expiry, revoked): no customer pickup code stays on a shared phone.
  useEffect(() => forgetOfflinePins(), []);
  const savedEmail = useSyncExternalStore(subscribeLastEmail, readLastEmail, () => "");
  const [typedEmail, setTypedEmail] = useState<string | null>(null);
  const email = typedEmail ?? savedEmail;
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(false);
  const [otp, setOtp] = useState("");
  const [needOtp, setNeedOtp] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!email.trim()) next.email = "Nhập email.";
    if (!password) next.password = "Nhập mật khẩu.";
    setErrors(next);
    setFailure(null);
    if (next.email || next.password) return;
    setBusy(true);
    const cleanEmail = email.trim();
    const res = await loginAction(cleanEmail, password, needOtp ? otp : undefined, remember);
    if (!res.ok) {
      setBusy(false);
      setFailure(res.error);
      return;
    }
    if (res.data.needOtp) {
      setBusy(false);
      setNeedOtp(true);
      return;
    }
    try {
      if (remember) window.localStorage.setItem(LAST_EMAIL_KEY, cleanEmail);
      else window.localStorage.removeItem(LAST_EMAIL_KEY);
      window.dispatchEvent(new Event(LAST_EMAIL_EVENT));
    } catch {
      /* ignore */
    }
    // One full page load into the signed-in area (iPhone test run 20/11/2026): push + refresh made Safari
    // navigate twice, so the first tap after signing in was cut off by the second load. A full load also
    // renders every layout fresh with the new session.
    window.location.assign(res.data.home);
  }

  return (
    <form onSubmit={submit} method="post" className="stack" noValidate>
      {compact ? <p className="muted small">Dành cho nhân viên, tài xế, quản lý và chủ hệ thống.</p> : null}
      {failure ? <Alert tone="danger">{failure}</Alert> : null}
      <Input
        id="login-email"
        name="username"
        label="Email"
        type="email"
        autoComplete="username"
        value={email}
        onChange={(e) => setTypedEmail(e.target.value)}
        error={errors.email}
        large
      />
      <div className="stack-sm">
        <Input
          id="login-password"
          name="password"
          label="Mật khẩu"
          type={showPw ? "text" : "password"}
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          large
        />
        <div className="spread" style={{ gap: 8, flexWrap: "wrap" }}>
          <Checkbox checked={remember} onChange={(e) => setRemember(e.target.checked)}>
            Ghi nhớ đăng nhập trên thiết bị này
          </Checkbox>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ padding: "0 10px", fontSize: 14 }}
            onClick={() => setShowPw((v) => !v)}
          >
            <Icon name="eye" size={18} />
            {showPw ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
          </button>
        </div>
      </div>
      {needOtp ? (
        <Input
          id="login-otp"
          name="one-time-code"
          label="Mã xác thực (6 số)"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={otp}
          onChange={(e) => setOtp(e.target.value)}
          hint="Mã đang hiện trong app xác thực."
          large
          autoFocus
        />
      ) : null}
      <p className="small muted">Quên mật khẩu? Nhờ quản lý hoặc chủ hệ thống đặt lại.</p>
      <Button type="submit" size="lg" block icon="arrow-right" loading={busy}>Đăng nhập</Button>
    </form>
  );
}
