"use client";

import { cMarkRead } from "@/app/actions/c";
import { Button } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

export function MarkRead() {
  const { busy, run } = useServerAction();
  return <Button size="sm" variant="ghost" icon="check" loading={busy} onClick={() => run(() => cMarkRead())}>Đánh dấu đã đọc</Button>;
}
