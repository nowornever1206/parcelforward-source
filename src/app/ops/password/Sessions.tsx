"use client";

import { cRevokeOtherSessions } from "@/app/actions/twostep";
import { Alert, Button, Card, CardBody, CardHead } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

type Row = { id: string; label: string; createdAt: string; expiresAt: string; current: boolean };
const vn = (iso: string) => new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });

// Unit 10a (L3): the account's open sessions; sign out every other device in one tap.
export function Sessions({ rows }: { rows: Row[] }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const others = rows.filter((r) => !r.current).length;
  return (
    <Card>
      <CardHead title="Phiên đăng nhập" icon="shield" as="h2" />
      <CardBody>
        <div className="stack-sm" data-testid="sessions">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <ul className="stack-sm">
            {rows.map((r) => (
              <li key={r.id} className="small">
                <strong>{r.label}</strong>{r.current ? " · máy này" : ""} — từ {vn(r.createdAt)}, hết hạn {vn(r.expiresAt)}
              </li>
            ))}
          </ul>
          {others ? (
            <div><Button variant="outline" icon="logout" loading={busy} onClick={() => run(() => cRevokeOtherSessions(), (d) => setNotice(`Đã đăng xuất ${d.count} thiết bị khác.`))}>Đăng xuất các thiết bị khác</Button></div>
          ) : <p className="tiny muted">Không có thiết bị nào khác đang đăng nhập.</p>}
        </div>
      </CardBody>
    </Card>
  );
}
