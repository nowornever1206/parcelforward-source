import { SubmitBusy } from "@/components/ui/SubmitBusy";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Icon } from "@/components/icons/Icon";
import { Badge, Card, EmptyState, Skeleton } from "@/components/ui";
import { auditLogPage } from "@/server/c/auditLog";
import { listAccounts } from "@/server/c/dashboard";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: "Nhật ký truy cập" };

// Unit 10a (M6): who did or looked at what. Owner only. Filters go in the URL: they hold no personal data
// (an account id, an action name, dates).
export default function AuditPage({ searchParams }: PageProps<"/ops/audit">) {
  return (
    <div className="stack-lg">
      <div>
        <h1>Nhật ký truy cập</h1>
        <p className="small muted">Mọi thao tác, lượt xem, tìm kiếm và xuất dữ liệu.</p>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

async function Loader({ searchParams }: { searchParams: PageProps<"/ops/audit">["searchParams"] }) {
  const user = await requirePageUser(["admin"]);
  const sp = await searchParams;
  const f = { userId: Number(one(sp.user)) || undefined, action: one(sp.action), from: one(sp.from), to: one(sp.to), page: Number(one(sp.page)) || 1 };
  const db = await getDb();
  const [data, accounts] = await Promise.all([auditLogPage(db, user, f), listAccounts(db, user)]);
  const href = (page: number) => {
    const p = new URLSearchParams();
    if (f.userId) p.set("user", String(f.userId));
    for (const k of ["action", "from", "to"] as const) if (f[k]) p.set(k, f[k]);
    if (page > 1) p.set("page", String(page));
    const qs = p.toString();
    return qs ? `/ops/audit?${qs}` : "/ops/audit";
  };
  return (
    <>
      <form method="get" className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label className="field"><span>Tài khoản</span>
          <select name="user" defaultValue={f.userId ? String(f.userId) : ""}>
            <option value="">Tất cả</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.email})</option>)}
          </select>
        </label>
        <label className="field"><span>Thao tác (bắt đầu bằng)</span><input name="action" defaultValue={f.action} placeholder="c.report" /></label>
        <label className="field"><span>Từ ngày</span><input type="date" name="from" defaultValue={f.from} /></label>
        <label className="field"><span>Đến ngày</span><input type="date" name="to" defaultValue={f.to} /></label>
        <SubmitBusy icon="filter">Lọc</SubmitBusy>
      </form>
      {data.rows.length ? (
        <Card>
          <div className="table-wrap">
            <table className="table" data-testid="audit-table">
              <thead><tr><th>Lúc</th><th>Ai</th><th>Thao tác</th><th>Đơn</th><th>Chi tiết</th></tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{r.at ? dt(r.at) : ""}</td>
                    <td>{r.who}</td>
                    <td><span className="mono">{r.action}</span> {r.outcome === "failure" ? <Badge tone="danger">không thành</Badge> : null}</td>
                    <td className="mono">{r.orderCode ?? ""}</td>
                    <td className="tiny mono" style={{ wordBreak: "break-all" }}>{r.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : <EmptyState title="Không có dòng nào khớp bộ lọc." />}
      <nav className="row" style={{ gap: 8 }} aria-label="Trang">
        {data.page > 1 ? <Link className="btn btn-outline" href={href(data.page - 1)}><Icon name="chevron-left" size={18} />Trang trước</Link> : null}
        <span className="small muted">Trang {data.page}</span>
        {data.hasMore ? <Link className="btn btn-outline" href={href(data.page + 1)}>Trang sau<Icon name="chevron-right" size={18} /></Link> : null}
      </nav>
    </>
  );
}
