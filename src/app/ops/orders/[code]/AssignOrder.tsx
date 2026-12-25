"use client";

import { useState } from "react";
import { cAssignOrder } from "@/app/actions/cAdmin";
import { Alert, Button, Card, CardBody, CardHead, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

// Agency manager gives the order to one staff account (G1). Staff see only their own orders.
export function AssignOrder({ code, staff, assignee, pic }: { code: string; staff: { id: number; name: string }[]; assignee: string | null; pic: string | null }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const current = staff.find((s) => s.name === assignee)?.id;
  const [userId, setUserId] = useState(current ? String(current) : "");
  return (
    <Card>
      <CardHead title="Giao đơn cho nhân viên" icon="user" as="h2" />
      <CardBody>
        <div className="stack-sm">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <p className="small muted" data-testid="assignee">
            {assignee ? `Đang giao cho: ${assignee}` : `Chưa giao riêng. Nhân viên thấy đơn: ${pic ?? "người tạo đơn"}.`}
          </p>
          <div className="row-wrap" style={{ alignItems: "flex-end" }}>
            <Select label="Nhân viên phụ trách" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Không giao riêng</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Button icon="check" loading={busy} disabled={userId === (current ? String(current) : "")} onClick={() => run(() => cAssignOrder(code, userId ? Number(userId) : null), () => setNotice("Đã giao đơn."))}>Giao đơn</Button>
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
