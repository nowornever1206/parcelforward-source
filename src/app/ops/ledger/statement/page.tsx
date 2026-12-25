import { SubmitBusy } from "@/components/ui/SubmitBusy";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt, vnd } from "@/components/c/CBadge";
import { Icon } from "@/components/icons/Icon";
import { Alert, Card, CardBody, CardHead, KeyValue, Skeleton } from "@/components/ui";
import { vnToday } from "@/lib/format";
import { ServiceError } from "@/server/audit";
import { listAgencies } from "@/server/c/dashboard";
import { agencyStatement } from "@/server/c/ledger";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: "Sao kê công nợ đại lý" };

const KIND_VI: Record<string, string> = { freight: "Cước gom", payment: "Đại lý trả", adjustment: "Điều chỉnh" };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function StatementPage({ searchParams }: PageProps<"/ops/ledger/statement">) {
  return (
    <div className="stack-lg">
      <div>
        <Link href="/ops/ledger" className="small">← Công nợ</Link>
        <h1>Sao kê công nợ đại lý</h1>
        <p className="small muted">Đầu kỳ, cước từng thùng, tiền trả, cuối kỳ.</p>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager"]);
  const db = await getDb();
  const sp = await searchParams;
  const today = vnToday();
  const from = one(sp.from) || `${today.slice(0, 8)}01`;
  const to = one(sp.to) || today;
  const agencies = user.role === "admin" ? await listAgencies(db) : [];
  const agencyId = user.role === "admin" ? Number(one(sp.agency) || agencies[0]?.id || 0) : user.agencyId ?? 0;
  let st: Awaited<ReturnType<typeof agencyStatement>> | null = null;
  let error: string | null = null;
  try {
    st = await agencyStatement(db, user, agencyId, from, to);
  } catch (err) {
    if (!(err instanceof ServiceError)) throw err;
    error = err.message;
  }
  const exportHref = `/api/c-report?format=statement&agency=${agencyId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  return (
    <>
      <Card>
        <CardBody>
          <form method="get" className="row-wrap" style={{ alignItems: "flex-end", gap: 10 }}>
            {user.role === "admin" ? (
              <label className="stack-sm small">
                Đại lý
                <select className="input" name="agency" defaultValue={String(agencyId)}>
                  {agencies.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                </select>
              </label>
            ) : null}
            <label className="stack-sm small">Từ ngày<input className="input" type="date" name="from" defaultValue={from} /></label>
            <label className="stack-sm small">Đến ngày<input className="input" type="date" name="to" defaultValue={to} /></label>
            <SubmitBusy icon="search">Xem sao kê</SubmitBusy>
            {st ? <a className="btn btn-outline" href={exportHref}><Icon name="download" size={18} />Xuất Excel (.xlsx)</a> : null}
          </form>
        </CardBody>
      </Card>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {st ? (
        <Card>
          <CardHead title={`ĐL ${st.agency.code} · ${st.agency.name}, ${st.from} → ${st.to}`} icon="file" as="h2" />
          <CardBody>
            <div className="stack">
              <KeyValue rows={[["Số dư đầu kỳ", vnd(st.openingVnd)]]} />
              {st.lines.length === 0 ? <p className="small muted">Không có bút toán trong kỳ.</p> : (
                <div className="table-wrap">
                  <table className="table" data-testid="statement-lines">
                    <caption className="sr-only">Bút toán trong kỳ</caption>
                    <thead><tr><th>Thời điểm</th><th>Loại</th><th>Chuyến</th><th>Thùng</th><th className="num">Cân tính cước</th><th className="num">Giá/kg</th><th className="num">Số tiền</th><th>Ghi chú</th></tr></thead>
                    <tbody>
                      {st.lines.map((l) => (
                        <tr key={l.id}>
                          <td>{dt(l.at)}</td><td>{KIND_VI[l.kind] ?? l.kind}</td>
                          <td className="mono">{l.tripCode ?? ""}</td><td className="mono">{l.boxCode ?? ""}</td>
                          <td className="num">{l.billableKg === null ? "" : `${l.billableKg} kg`}</td>
                          <td className="num">{l.ratePerKgVnd === null ? "" : vnd(l.ratePerKgVnd)}</td>
                          <td className="num">{vnd(l.amountVnd)}</td><td className="small">{l.note ?? ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {st.truncated ? <Alert tone="warning">Chỉ liệt kê {st.lines.length}/{st.lineCount} dòng; tổng bên dưới tính đủ. Hãy chia nhỏ khoảng ngày.</Alert> : null}
              <KeyValue rows={[
                ["Cước gom trong kỳ", vnd(st.freightVnd)], ["Đại lý trả trong kỳ", vnd(st.paymentsVnd)], ["Điều chỉnh trong kỳ", vnd(st.adjustmentsVnd)],
                ["Số dư cuối kỳ", vnd(st.closingVnd)],
              ]} />
              <p className="small" data-testid="statement-closing">Cuối kỳ: <strong className="num">{vnd(st.closingVnd)}</strong></p>
            </div>
          </CardBody>
        </Card>
      ) : null}
    </>
  );
}
