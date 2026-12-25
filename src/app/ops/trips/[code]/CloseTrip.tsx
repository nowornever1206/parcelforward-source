"use client";

import { cCloseTrip } from "@/app/actions/c";
import { Alert, Button } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

export function CloseTrip({ code }: { code: string }) {
  const { busy, error, run } = useServerAction();
  return (
    <span className="stack-sm">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Button variant="outline" icon="lock" loading={busy} onClick={() => run(() => cCloseTrip(code))}>Đóng chuyến (thu hồi quyền tài xế)</Button>
    </span>
  );
}
