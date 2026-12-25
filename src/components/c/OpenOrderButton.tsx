"use client";

import { cOpenMyOrder } from "@/app/actions/c";
import { Button } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

/** "Đơn của tôi" → the order's own page (a fresh link while in progress, the tracking page once finished). */
export function OpenOrderButton({ code }: { code: string }) {
  const { busy, error, run } = useServerAction();
  return (
    <span className="stack-sm">
      <Button size="sm" variant="outline" icon="arrow-right" aria-label={`Xem đơn ${code}`} loading={busy} onClick={() => run(() => cOpenMyOrder(code), (d) => window.location.assign(d.href), false)}>Xem đơn</Button>
      {error ? <span className="tiny" role="alert">{error}</span> : null}
    </span>
  );
}
