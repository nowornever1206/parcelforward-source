import { logError } from "@/server/log";
import { NextResponse, type NextRequest } from "next/server";
import { ServiceError, audit } from "@/server/audit";
import { periodReport, reportCsv } from "@/server/c/ledger";
import { buildPeriodExcelBuffer, buildPeriodZipBundle, buildStatementExcel, exportGuard, periodOrderRows } from "@/server/c/reportExport";
import { getDb } from "@/server/db";
import { requireActionUser } from "@/server/session";

export const maxDuration = 60;

const ACTION = "c.report.exported";

// Report download for a date range:
//  - format=csv  (default): UTF-8 BOM CSV summary
//  - format=xlsx: multi-sheet Excel workbook (Agency Summary + Order Details + Ledger 2)
//  - format=zip:  ZIP bundle containing the Excel workbook + per-order PDF dossiers (Spec Flow 2.6)
//  - format=statement: one agency's statement (unit 09)
// Unit 10a: a two-step code from the last 5 minutes first (else the step-up page, then back here), a daily cap
// per account, a watermark (email, time, request id) in the file, and the row count + request id in the audit.
export async function GET(request: NextRequest) {
  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  const format = (request.nextUrl.searchParams.get("format") ?? "csv").toLowerCase();
  try {
    const user = await requireActionUser(["admin", "manager"]);
    const db = await getDb();
    const agencyId = format === "statement" ? Number(request.nextUrl.searchParams.get("agency") ?? "") : undefined;
    const base = { format, from, to, ...(agencyId !== undefined ? { agencyId } : {}) };
    const wm = await exportGuard(db, user, ACTION, base);
    const done = (rows: number) => audit(db, user, ACTION, null, "success", { ...base, rows, requestId: wm.requestId });
    const file = (body: BodyInit, type: string, name: string) =>
      new NextResponse(body, { headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
    const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (format === "statement") {
      // Unit 09: a manager asking for another agency is refused and audited.
      const st = await buildStatementExcel(db, user, agencyId!, from, to, wm).catch(async (err) => {
        if (err instanceof ServiceError) await audit(db, user, ACTION, null, "failure", { ...base, reason: err.message });
        throw err;
      });
      await done(st.rows);
      return file(new Uint8Array(st.buf), XLSX, `sao-ke-dl-${st.agencyCode}-${from}-${to}.xlsx`);
    }
    if (format === "xlsx") {
      const loaded = await periodOrderRows(db, user, from, to, 93);
      const buf = await buildPeriodExcelBuffer(db, user, from, to, loaded, wm);
      await done(loaded.items.length);
      return file(new Uint8Array(buf), XLSX, `bao-cao-${from}-${to}.xlsx`);
    }
    if (format === "zip") {
      const z = await buildPeriodZipBundle(db, user, from, to, wm);
      await done(z.rows);
      return file(new Uint8Array(z.buf), "application/zip", `bao-cao-chung-tu-${from}-${to}.zip`);
    }
    const rows = await periodReport(db, user, from, to);
    await done(rows.length);
    return file(reportCsv(rows, from, to), "text/csv; charset=utf-8", `bao-cao-${from}-${to}.csv`);
  } catch (err) {
    if (err instanceof ServiceError) return NextResponse.json({ error: err.message }, { status: err.code === "auth" ? 401 : err.code === "forbidden" ? 403 : err.code === "not_found" ? 404 : err.code === "locked" ? 429 : 400 });
    logError("api/c-report", err);
    return NextResponse.json({ error: "Không tạo được báo cáo." }, { status: 500 });
  }
}
