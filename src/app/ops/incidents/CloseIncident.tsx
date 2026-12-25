"use client";

import { useState } from "react";
import { cCloseIncident } from "@/app/actions/c";
import { Alert, Button, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

export function CloseIncident({ id }: { id: number }) {
  const { busy, error, run } = useServerAction();
  const [text, setText] = useState("");
  return (
    <div className="row-wrap" style={{ alignItems: "flex-end" }}>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Input label="Cách giải quyết" value={text} onChange={(e) => setText(e.target.value)} />
      <Button size="sm" icon="check" loading={busy} disabled={!text.trim()} onClick={() => run(() => cCloseIncident(id, text))}>Đóng sự cố</Button>
    </div>
  );
}
