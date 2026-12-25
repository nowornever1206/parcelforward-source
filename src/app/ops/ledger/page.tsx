import type { Metadata } from "next";
import { vnToday } from "@/lib/format";
import Link from "next/link";
import { Suspense } from "react";
import { dt, vnd } from "@/components/c/CBadge";
import { Icon } from "@/components/icons/Icon";
import { Badge, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { listAgencyRates } from "@/server/c/customers";
import { agencyLedger, codBook, freightBook } from "@/server/c/ledger";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { AgencyRatesCard } from "./AgencyRatesCard";
import { LedgerForms } from "./LedgerForms";
import { ReportExportCard } from "./ReportExportCard";

export const metadata: Metadata = { title: "Công nợ" };

export default function LedgerPage() {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Công nợ và thu hộ</h1>
          <p>Ba sổ riêng: công nợ khách, công nợ đại lý, thu hộ.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin", "manager"]);
  const db = await getDb();
  const [agencies, cod, freight, agencyRates] = await Promise.all([
    agencyLedger(db, user),
    codBook(db, user),
    freightBook(db, user),
    user.role === "manager" ? listAgencyRates(db, user) : Promise.resolve([]),
  ]);
  const today = vnToday();
  const monthStart = `${today.slice(0, 8)}01`;
  return (
    <>
      <ReportExportCard today={today} monthStart={monthStart} />

      {user.role === "manager" ? <AgencyRatesCard rates={agencyRates} /> : null}

      <Card>
        <CardHead title="Công nợ đại lý: cước gom đại lý ↔ chủ hệ thống" icon="file" as="h2" action={<Link className="btn btn-outline btn-sm" href="/ops/ledger/statement"><Icon name="calendar" size={18} />Sao kê theo kỳ</Link>} />
        <CardBody>
          <div className="stack">
            {agencies.map((a) => (
              <div key={a.agencyId} className="review stack-sm" data-testid={`ledger-${a.agencyCode}`}>
                <div className="spread"><strong>Đại lý {a.agencyCode} · {a.agencyName}</strong><span>Đang nợ: <strong className="num">{vnd(a.balanceVnd)}</strong></span></div>
                <ul className="plain-list small">
                  {a.entries.slice(-15).map((e) => <li key={e.id}>{dt(e.at)} · {e.kind === "freight" ? "Cước" : e.kind === "payment" ? "Đại lý trả" : "Điều chỉnh"} {vnd(e.amountVnd)}{e.boxCode ? ` · thùng ${e.boxCode}` : ""}{e.note ? ` · ${e.note}` : ""}</li>)}
                  {!a.entries.length ? <li className="muted">Chưa có bút toán.</li> : null}
                </ul>
              </div>
            ))}
          </div>
        </CardBody>
      </Card>

      {user.role === "admin" ? <LedgerForms agencies={agencies.map((a) => ({ id: a.agencyId, name: `${a.agencyCode} · ${a.agencyName}` }))} codOrders={[
        ...cod.filter((c) => c.atPartner > 0 || c.atOwner > 0).map((c) => ({ code: c.code, atPartner: c.atPartner, atOwner: c.atOwner, kind: "cod" as const })),
        ...freight.filter((f) => f.atPartner > 0 || f.atOwner > 0).map((f) => ({ code: f.code, atPartner: f.atPartner, atOwner: f.atOwner, kind: "freight" as const })),
      ]} /> : null}

      <Card>
        <CardHead title="Thu hộ: tiền thu hộ đang ở đâu" icon="map-pin" as="h2" />
        <CardBody>
          {cod.length === 0 ? <p className="small muted">Chưa có đơn thu hộ.</p> : (
            <div className="table-wrap">
              <table className="table" data-testid="cod-book">
                <caption className="sr-only">Thu hộ theo đơn</caption>
                <thead><tr><th>Đơn</th><th className="num">Thu hộ</th><th className="num">Đã thu</th><th className="num">Ở trung chuyển</th><th className="num">Ở chủ hệ thống</th><th className="num">Ở đại lý</th><th className="num">Đã trả khách</th></tr></thead>
                <tbody>
                  {cod.map((c) => (
                    <tr key={c.code}>
                      <td><Link href={`/ops/orders/${c.code}`} className="mono">{c.code}</Link> {c.overdue ? <Badge tone="danger">Quá hạn nộp</Badge> : null}</td>
                      <td className="num">{vnd(c.codVnd)}</td><td className="num">{vnd(c.collected)}</td><td className="num">{vnd(c.atPartner)}</td>
                      <td className="num">{vnd(c.atOwner)}</td><td className="num">{vnd(c.atAgency)}</td><td className="num">{vnd(c.paidToCustomer)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      {freight.length ? (
        <Card>
          <CardHead title="Thu hộ: cước người nhận trả (thu ở đầu nhận)" icon="truck" as="h2" />
          <CardBody>
            <p className="small muted">Tiền của đại lý, không trả khách gửi.</p>
            <div className="table-wrap">
              <table className="table" data-testid="freight-book">
                <caption className="sr-only">Cước người nhận trả theo đơn</caption>
                <thead><tr><th>Đơn</th><th className="num">Cước báo giá</th><th className="num">Đã thu</th><th className="num">Ở trung chuyển</th><th className="num">Ở chủ hệ thống</th><th className="num">Đã tới đại lý</th></tr></thead>
                <tbody>
                  {freight.map((f) => (
                    <tr key={f.code}>
                      <td><Link href={`/ops/orders/${f.code}`} className="mono">{f.code}</Link></td>
                      <td className="num">{vnd(f.feeVnd)}</td><td className="num">{vnd(f.collected)}</td><td className="num">{vnd(f.atPartner)}</td>
                      <td className="num">{vnd(f.atOwner)}</td><td className="num">{vnd(f.toAgency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}
