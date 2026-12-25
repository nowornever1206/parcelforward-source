import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Badge, Card, EmptyState, Skeleton } from "@/components/ui";
import { BOX_STATUS } from "@/lib/c/labels";
import { listBoxes } from "@/server/c/boxes";
import { boxStatusCounts, listRoutes } from "@/server/c/dashboard";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { NewBox } from "./NewBox";

export const metadata: Metadata = { title: "Thùng" };

export default function BoxesPage({ searchParams }: PageProps<"/ops/boxes">) {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Thùng</h1>
          <p>Gom đơn cùng tuyến vào thùng, niêm phong có ảnh.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={300} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager", "staff"]);
  const sp = await searchParams;
  const status = typeof sp.status === "string" && sp.status in BOX_STATUS ? sp.status : "";
  const db = await getDb();
  const [boxes, routes, counts] = await Promise.all([
    listBoxes(db, user, { status: status || undefined }),
    listRoutes(db),
    boxStatusCounts(db, user),
  ]);
  const totalCount = Object.values(counts).reduce((acc, v) => acc + v, 0);
  const badgeTone = (st: string) =>
    st === "open" ? "warning" : st === "held" ? "danger" : st === "sealed" ? "primary" : "success";

  return (
    <>
      {user.role !== "admin" ? <NewBox routes={routes.map((r) => ({ id: r.id, name: r.name }))} /> : null}
      <nav className="chips" aria-label="Lọc trạng thái thùng">
        <Link href="/ops/boxes" className="chip" aria-current={!status ? "page" : undefined}>
          Tất cả ({totalCount})
        </Link>
        {Object.keys(BOX_STATUS)
          .filter((s) => (counts[s] ?? 0) > 0 || s === status)
          .map((s) => (
            <Link
              key={s}
              href={`/ops/boxes?status=${s}`}
              className={`chip${s === "held" && (counts[s] ?? 0) > 0 ? " is-danger" : ""}`}
              aria-current={status === s ? "page" : undefined}
            >
              {BOX_STATUS[s]} ({counts[s] ?? 0})
            </Link>
          ))}
      </nav>
      <Card>
        {boxes.length === 0 ? <EmptyState icon="package" title="Chưa có thùng" /> : (
          <>
            <ul className="c-box-cards" aria-label="Danh sách thùng">
              {boxes.map((b) => (
                <li key={b.code}>
                  <Link href={`/ops/boxes/${b.code}`} className="c-order-card">
                    <div className="top">
                      <span className="mono strong">{b.code}</span>
                      <Badge tone={badgeTone(b.status)}>{b.statusVi}</Badge>
                    </div>
                    <div className="small">{b.routeName} · {b.orders} đơn · {b.parcels} kiện</div>
                    <div className="tiny muted">
                      Mã ngoài <span className="mono">{b.extCode}</span>{b.tripCode ? ` · Chuyến ${b.tripCode}` : ""} · {dt(b.createdAt)}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="table-wrap boxes-table">
              <table className="table">
                <caption className="sr-only">Danh sách thùng</caption>
                <thead><tr><th>Mã thùng</th><th>Trạng thái</th><th>Tuyến</th><th className="num">Đơn</th><th className="num">Kiện</th><th>Chuyến</th><th>Tạo</th></tr></thead>
                <tbody>
                  {boxes.map((b) => (
                    <tr key={b.code}>
                      <td><Link href={`/ops/boxes/${b.code}`} className="mono strong">{b.code}</Link><div className="tiny muted">{b.extCode}</div></td>
                      <td><Badge tone={badgeTone(b.status)}>{b.statusVi}</Badge></td>
                      <td>{b.routeName}</td>
                      <td className="num">{b.orders}</td>
                      <td className="num">{b.parcels}</td>
                      <td className="mono small">{b.tripCode ?? "—"}</td>
                      <td className="small muted">{dt(b.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
