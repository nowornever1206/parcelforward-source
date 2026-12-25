"use client";

import { useState } from "react";
import { cStepUp } from "@/app/actions/twostep";
import { Alert, Button, Input } from "@/components/ui";

export function StepUpForm({ next }: { next: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await cStepUp(code.trim());
        setBusy(false);
        if (!r.ok) return setError(r.error);
        window.location.assign(next);
      }}
    >
      <p className="small">Nhập mã 6 số trong ứng dụng xác thực.</p>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Input id="stepup-code" label="Mã xác thực (6 số)" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
      <Button type="submit" icon="lock" loading={busy}>Xác nhận</Button>
    </form>
  );
}
