import { SubmitBusy } from "@/components/ui/SubmitBusy";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Alert, Badge, Card, CardBody, CardHead, Skeleton } from "@/components/ui";
import { getDb } from "@/server/db";
import { activeListId, listPriceLists, lookupZone, priceSurcharges, priceTable, priceTables } from "@/server/pricing/lists";
import { requirePageUser } from "@/server/session";

export const metadata: Metadata = { title: "Bảng giá vốn" };

const ZONE_SCHEMES: [string, string][] = [
  ["au_air", "Úc bay: mã bưu chính → METRO 1/2, OTHER, REMOTE"],
  ["au_sea", "Úc đường biển: mã bưu chính → METRO/REMOTE"],
  ["nz", "New Zealand: mã bưu chính → Zone 1-5"],
  ["us_zip3", "Mỹ: ZIP → UPS zone"],
  ["us_das", "Mỹ: ZIP vùng sâu vùng xa"],
];

const fmt = (v: number | null, currency: string) =>
  v === null ? "—" : currency === "VND" ? Math.round(v).toLocaleString("vi-VN") : v.toLocaleString("vi-VN", { maximumFractionDigits: 2 });

// Plan 10 P1: read-only view of the supplier price list (internal prices: owner and agency managers only).
export default function PriceListPage({ searchParams }: PageProps<"/ops/bang-gia">) {
  return (
    <div className="stack-lg">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Bảng giá vốn</h1>
          <p>Giá hãng bán đại lý. Khách và đối tác không thấy.</p>
        </div>
      </div>
      <Suspense fallback={<Skeleton height={400} />}>
        <Loader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Loader({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager"]);
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const db = await getDb();
  const listId = await activeListId(db);
  if (!listId) return <Alert tone="info" title="Chưa có bảng giá đang dùng">Chủ hệ thống nạp file Excel bảng giá để bắt đầu.</Alert>;
  const list = (await listPriceLists(db, user)).find((l) => Number(l.id) === listId)!;
  const tables = await priceTables(db, user, listId);
  const code = one("t") || tables[0]?.code;
  const t = code ? await priceTable(db, user, listId, code) : null;
  const scheme = one("scheme") || "au_air";
  const pc = one("pc").slice(0, 20);
  const zone = pc ? await lookupZone(db, user, listId, scheme, pc) : null;
  const surcharges = one("phu-thu") ? await priceSurcharges(db, user, listId) : null;
  const summary = list.summary as { cells: number; surcharges: number; zones: Record<string, number> };

  return (
    <>
      <p className="small muted" data-testid="price-list-version">
        Bản đang dùng: <strong>{String(list.source_name)}</strong>{list.effective_label ? ` · hiệu lực ${String(list.effective_label)}` : ""} · {summary.cells.toLocaleString("vi-VN")} ô giá · {Object.values(summary.zones).reduce((a, b) => a + b, 0).toLocaleString("vi-VN")} dòng zone · {summary.surcharges} mục phụ thu
      </p>

      <Card>
        <CardHead title="Tra zone theo mã bưu chính" icon="map-pin" as="h2" />
        <CardBody>
          <form method="get" className="row-wrap" style={{ alignItems: "flex-end" }}>
            {code ? <input type="hidden" name="t" value={code} /> : null}
            <label className="stack-sm">
              <span className="small">Bảng zone</span>
              <select className="input" name="scheme" defaultValue={scheme} aria-label="Bảng zone">
                {ZONE_SCHEMES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <label className="stack-sm">
              <span className="small">Mã bưu chính</span>
              <input className="input" name="pc" defaultValue={pc} aria-label="Mã bưu chính" inputMode="numeric" style={{ maxWidth: 160 }} />
            </label>
            <SubmitBusy variant="secondary" icon="search">Tra</SubmitBusy>
          </form>
          {pc ? (
            <p style={{ marginTop: 12 }} data-testid="zone-result">
              {zone ? <>Mã <span className="mono">{pc}</span>: <strong>{zone.zone}</strong>{zone.extra && Object.keys(zone.extra).length ? <span className="small muted"> · {Object.entries(zone.extra).map(([k, v]) => `${k}: ${String(v)}`).join(" · ")}</span> : null}{"conflict" in zone && zone.conflict ? <span className="small" style={{ color: "var(--c-warning-text)" }}> · Bảng giá ghi mã này 2 lần, lần sau là {zone.conflict.join(", ")}: hỏi lại hãng.</span> : null}</>
                : <>Không có mã <span className="mono">{pc}</span> trong bảng này.</>}
            </p>
          ) : null}
        </CardBody>
      </Card>

      <nav className="chips" aria-label="Chọn bảng giá">
        {tables.map((x) => (
          <Link key={x.code} href={`/ops/bang-gia?t=${x.code}`} className="chip" aria-pressed={x.code === code}>{x.title}</Link>
        ))}
        <Link href={`/ops/bang-gia?t=${code}&phu-thu=1`} className="chip" aria-pressed={Boolean(surcharges)}>Phụ thu ({summary.surcharges})</Link>
      </nav>

      {surcharges ? (
        <Card>
          <CardHead title="Phụ thu an ninh và hải quan" icon="shield" as="h2" />
          <div className="table-wrap">
            <table className="table" data-testid="surcharges">
              <thead><tr><th>Nhóm</th><th>Mặt hàng</th><th>Mức trong file</th><th>Ghi chú</th></tr></thead>
              <tbody>
                {surcharges.map((s, i) => (
                  <tr key={i}>
                    <td className="small">{String(s.grp)}</td>
                    <td>{String(s.label)}</td>
                    <td>{String(s.raw)}</td>
                    <td>{s.not_accepted ? <Badge tone="danger">Không nhận</Badge> : s.case_by_case ? <Badge tone="warning">Kiểm riêng</Badge> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : t ? (
        <Card>
          <CardHead title={t.title} icon="tag" as="h2" action={<span className="small muted">{t.currency}{t.kind === "steps" ? " · theo bậc cân" : " · theo khung"}</span>} />
          <CardBody>
            <div className="stack-sm small">
              {t.meta.divisor ? <span>Cân quy đổi: Dài × Rộng × Cao / {String(t.meta.divisor)}</span> : null}
              {t.meta.vat ? <span>{String(t.meta.vat)}</span> : null}
              {t.meta.transit ? <span>Thời gian: {String(t.meta.transit)}</span> : null}
              {t.meta.note ? <span>{String(t.meta.note)}</span> : null}
              {t.meta.question ? <Alert tone="warning" title="Cần xác nhận với hãng">{String(t.meta.question)}</Alert> : null}
            </div>
          </CardBody>
          <div className="table-wrap">
            <table className="table" data-testid="price-grid">
              <thead><tr><th>{t.kind === "steps" ? "Cân (kg)" : "Mức"}</th>{t.columns.map((c) => <th key={c.key} className="num">{c.label}</th>)}</tr></thead>
              <tbody>
                {t.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="mono">{r.label}{r.kind === "per_kg" ? <span className="tiny muted"> · /kg</span> : null}</td>
                    {t.columns.map((c) => {
                      const cell = t.grid[r.key]?.[c.key];
                      return <td key={c.key} className="num mono" title={cell ? `${cell.src} · trong file: ${cell.raw}` : undefined}>{cell ? (cell.amount === null ? cell.raw : fmt(cell.amount, t.currency)) : ""}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      <p className="tiny muted">Đã làm tròn tới đồng. Rê chuột lên ô để xem số gốc.</p>
    </>
  );
}
