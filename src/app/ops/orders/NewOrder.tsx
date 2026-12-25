"use client";

import Link from "next/link";
import { useState } from "react";
import { cCreateDraft } from "@/app/actions/c";
import { Alert, Button, Card, CardBody, CardHead, Input, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

// Staff create the order and send the link; the customer declares the goods on their own phone.
export function NewOrder({ routes, agencies }: { routes: { id: number; name: string }[]; agencies: { id: number; name: string }[] }) {
  const { busy, error, run } = useServerAction();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [routeId, setRouteId] = useState(String(routes[0]?.id ?? ""));
  const [agencyId, setAgencyId] = useState(String(agencies[0]?.id ?? ""));
  const [created, setCreated] = useState<{ code: string; url: string; qr: string } | null>(null);
  const [copied, setCopied] = useState(false);
  // Closed by default: on a phone the order list comes first, the form opens on demand.
  const [show, setShow] = useState(false);

  if (!show) return <div><Button icon="plus" onClick={() => setShow(true)}>Tạo đơn mới</Button></div>;

  return (
    <Card>
      <CardHead title="Tạo đơn mới" icon="plus" as="h2" action={<Button variant="ghost" size="sm" icon="x" aria-label="Đóng form tạo đơn" onClick={() => setShow(false)} />} />
      <CardBody>
        <div className="stack">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          <div className="grid-4 parcel-grid">
            <Input label="SĐT người gửi" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <Input label="Tên người gửi (nếu biết)" value={name} onChange={(e) => setName(e.target.value)} />
            <Select label="Tuyến" value={routeId} onChange={(e) => setRouteId(e.target.value)}>
              {routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            {agencies.length ? (
              <Select label="Đại lý" value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
                {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            ) : <span />}
          </div>
          <div>
            <Button
              icon="plus"
              loading={busy}
              onClick={() => run(() => cCreateDraft({ senderPhone: phone, senderName: name, routeId: Number(routeId), agencyId: agencies.length ? Number(agencyId) : undefined }), async (d) => {
                const url = `${window.location.origin}/k/${d.token}`;
                setCreated({ code: d.code, url, qr: await (await import("qrcode")).default.toString(url, { type: "svg", margin: 1 }) });
                setPhone("");
                setName("");
              })}
            >
              Tạo đơn và lấy link khai báo
            </Button>
          </div>
          {created ? (
            <Alert tone="success" title={`Đã tạo đơn ${created.code}`}>
              <div className="stack-sm">
                <span>Gửi link cho khách qua Zalo / SMS. Link chỉ hiện một lần.</span>
                <code className="mono small" data-testid="customer-link" style={{ wordBreak: "break-all" }}>{created.url}</code>
                <div className="row-wrap">
                  <Button size="sm" variant="secondary" icon={copied ? "check" : "clipboard"} onClick={async () => { await navigator.clipboard?.writeText(created.url).catch(() => {}); setCopied(true); }}>{copied ? "Đã chép" : "Chép link"}</Button>
                  <Link href={`/ops/orders/${created.code}`} className="btn btn-outline btn-sm">Mở đơn</Link>
                </div>
                <div className="qr" aria-label="Mã QR link khai báo" dangerouslySetInnerHTML={{ __html: created.qr }} />
              </div>
            </Alert>
          ) : null}
        </div>
      </CardBody>
    </Card>
  );
}
