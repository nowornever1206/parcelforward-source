"use client";

import { cDecidePiiChange } from "@/app/actions/c";
import { Alert, Button } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

const FIELD_VI: Record<string, string> = { receiver_name: "Tên người nhận", receiver_phone: "SĐT người nhận", receiver_address: "Địa chỉ người nhận" };
type Pending = { by: string; at: string | null; reason: string; fields: string[]; changes: { field: string; from: unknown; to: unknown }[] | null };

// Unit 10a (M4): a receiver change asked for after checking started waits here for the owner.
export function PiiPending({ code, pending, owner }: { code: string; pending: Pending; owner: boolean }) {
  const { busy, error, run } = useServerAction();
  return (
    <Alert tone="warning" title="Thay đổi người nhận chờ chủ hệ thống duyệt">
      <div className="stack-sm" data-testid="pii-pending">
        {error ? <Alert tone="danger">{error}</Alert> : null}
        <span>{pending.by} xin đổi: {pending.fields.map((f) => FIELD_VI[f] ?? f).join(", ")}. Lý do: {pending.reason}</span>
        {pending.changes ? (
          <ul className="small">
            {pending.changes.map((c) => <li key={c.field}>{FIELD_VI[c.field] ?? c.field}: {String(c.from ?? "—")} → <strong>{String(c.to ?? "—")}</strong></li>)}
          </ul>
        ) : null}
        {owner ? (
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" icon="check" loading={busy} onClick={() => run(() => cDecidePiiChange(code, true))}>Duyệt thay đổi</Button>
            <Button size="sm" variant="outline" icon="x" loading={busy} onClick={() => run(() => cDecidePiiChange(code, false))}>Từ chối</Button>
          </div>
        ) : <span className="small">Chờ chủ hệ thống duyệt.</span>}
      </div>
    </Alert>
  );
}
