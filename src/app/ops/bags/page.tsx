import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { dt } from "@/components/c/CBadge";
import { Badge, Card, EmptyState, Skeleton } from "@/components/ui";
import { listMasterBags } from "@/server/c/bags";
import { listRoutes } from "@/server/c/dashboard";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { NewBag } from "./NewBag";

export const metadata: Metadata = { title: "Bao tổng" };

export default function BagsPage() {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Bao tổng (gộp nhiều thùng)</h1>
          <p>Gộp thùng cùng tuyến vào 1 bao, 1 dây seal.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={240} />}>
        <Loader />
      </Suspense>
    </div>
  );
}

async function Loader() {
  const user = await requirePageUser(["admin", "manager", "staff"]);
  const db = await getDb();
  const [bags, routes] = await Promise.all([listMasterBags(db, user), listRoutes(db)]);
  return (
    <>
      {user.role !== "admin" ? <NewBag routes={routes.map((r) => ({ id: r.id, name: r.name }))} /> : null}
      <Card>
        {bags.length === 0 ? (
          <EmptyState icon="box" title="Chưa có bao tổng" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Danh sách bao tổng</caption>
              <thead>
                <tr><th>Mã bao</th><th>Mã ngoài</th><th>Tuyến</th><th>Thùng</th><th>Trạng thái</th><th>Chuyến</th><th>Ngày tạo</th></tr>
              </thead>
              <tbody>
                {bags.map((g) => (
                  <tr key={g.code}>
                    <td><Link href={`/ops/bags/${g.code}`} className="mono strong">{g.code}</Link></td>
                    <td className="mono">{g.extCode}</td>
                    <td>{g.routeName}</td>
                    <td className="num">{g.boxes}</td>
                    <td><Badge tone={g.status === "handed" ? "success" : g.status === "held" ? "danger" : "info"}>{g.statusVi}</Badge></td>
                    <td className="mono">{g.tripCode ?? "—"}</td>
                    <td>{dt(g.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
