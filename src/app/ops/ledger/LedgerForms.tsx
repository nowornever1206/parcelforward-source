"use client";

import { useState } from "react";
import { cAgencyEntry, cRecordCod } from "@/app/actions/c";
import { Alert, Button, Card, CardBody, CardHead, Input, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { usePressId } from "@/components/usePressId";

const money = (s: string) => Number(s.replace(/[.\s]/g, ""));

export function LedgerForms({ agencies, codOrders }: { agencies: { id: number; name: string }[]; codOrders: { code: string; atPartner: number; atOwner: number; kind?: "cod" | "freight" }[] }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [pay, setPay] = useState({ agencyId: String(agencies[0]?.id ?? ""), kind: "payment" as "payment" | "adjustment", amount: "", note: "" });
  // COD lines keep the plain order code as their value; freight lines are "freight:<code>".
  const keyOf = (c: { code: string; kind?: "cod" | "freight" }) => (c.kind === "freight" ? `freight:${c.code}` : c.code);
  const [cod, setCod] = useState({ order: codOrders[0] ? keyOf(codOrders[0]) : "", stage: "remitted_to_owner" as "remitted_to_owner" | "paid_to_agency", amount: "" });
  // One id per money entry: a retried press after a lost reply is not written twice.
  const [payId, renewPayId] = usePressId([pay.agencyId, pay.kind, pay.amount, pay.note]);
  const [codId, renewCodId] = usePressId([cod.order, cod.stage, cod.amount]);
  return (
    <div className="grid-2">
      <Card>
        <CardHead title="Ghi tiền đại lý trả / điều chỉnh" icon="credit-card" as="h2" />
        <CardBody>
          <div className="stack">
            {error ? <Alert tone="danger">{error}</Alert> : null}
            {notice ? <Alert tone="success">{notice}</Alert> : null}
            <Select label="Đại lý" value={pay.agencyId} onChange={(e) => setPay({ ...pay, agencyId: e.target.value })}>{agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
            <Select label="Loại" value={pay.kind} onChange={(e) => setPay({ ...pay, kind: e.target.value as "payment" | "adjustment" })}>
              <option value="payment">Đại lý trả tiền</option>
              <option value="adjustment">Điều chỉnh (số âm để giảm nợ)</option>
            </Select>
            <Input label="Số tiền (VND)" inputMode="numeric" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
            <Input label="Ghi chú / lý do" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} />
            <div><Button icon="check" loading={busy} onClick={() => run(() => cAgencyEntry({ agencyId: Number(pay.agencyId), kind: pay.kind, amountVnd: money(pay.amount), note: pay.note }, payId), () => { setPay({ ...pay, amount: "", note: "" }); renewPayId(); setNotice("Đã ghi sổ."); })}>Ghi sổ</Button></div>
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardHead title="Thu hộ: ghi chuyển tiền" icon="arrow-right" as="h2" />
        <CardBody>
          {codOrders.length === 0 ? <p className="small muted">Không có tiền thu hộ nào đang chờ chuyển.</p> : (
            <div className="stack">
              <Select label="Đơn" value={cod.order} onChange={(e) => setCod({ ...cod, order: e.target.value })}>{codOrders.map((c) => <option key={keyOf(c)} value={keyOf(c)}>{c.code}{c.kind === "freight" ? " · CƯỚC người nhận trả" : ""} · ở trung chuyển {c.atPartner.toLocaleString("vi-VN")} · ở chủ HT {c.atOwner.toLocaleString("vi-VN")}</option>)}</Select>
              <Select label="Chặng" value={cod.stage} onChange={(e) => setCod({ ...cod, stage: e.target.value as "remitted_to_owner" | "paid_to_agency" })}>
                <option value="remitted_to_owner">Trung chuyển đã nộp chủ hệ thống</option>
                <option value="paid_to_agency">Chủ hệ thống đã chuyển đại lý</option>
              </Select>
              <Input label="Số tiền (VND)" inputMode="numeric" value={cod.amount} onChange={(e) => setCod({ ...cod, amount: e.target.value })} />
              <div><Button icon="check" loading={busy} onClick={() => run(() => cRecordCod(cod.order.replace(/^freight:/, ""), cod.stage, money(cod.amount), "", codId, cod.order.startsWith("freight:") ? "freight" : "cod"), () => { setCod({ ...cod, amount: "" }); renewCodId(); setNotice("Đã ghi chuyển thu hộ."); })}>Ghi chuyển</Button></div>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
