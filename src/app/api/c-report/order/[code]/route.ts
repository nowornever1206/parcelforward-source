import { logError } from "@/server/log";
import { NextResponse, type NextRequest } from "next/server";
import { normalizeOrderCode } from "@/lib/orderCode";
import { ServiceError, audit } from "@/server/audit";
import { buildOrderPdf, exportGuard } from "@/server/c/reportExport";
import { getDb } from "@/server/db";
import { requireActionUser } from "@/server/session";

export const maxDuration = 60;

// Binary PDF dossier download for a single consolidation order (full history, custody chain, 3-way check).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const canonical = normalizeOrderCode(code);
  try {
    const user = await requireActionUser(["admin", "manager", "staff"]);
    const db = await getDb();
    // Unit 10a (D4): daily cap, watermark footer, row count + request id in the audit. No step-up: staff download it too.
    const wm = await exportGuard(db, user, "c.order.pdf_exported");
    const bytes = await buildOrderPdf(db, user, canonical, wm);
    await audit(db, user, "c.order.pdf_exported", canonical, "success", { rows: 1, requestId: wm.requestId });
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="ho-so-${encodeURIComponent(canonical)}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ServiceError) {
      const status = err.code === "auth" ? 401 : err.code === "forbidden" ? 403 : err.code === "not_found" ? 404 : err.code === "locked" ? 429 : 400;
      return NextResponse.json({ error: err.message }, { status });
    }
    logError("api/c-report/order/[code]", err);
    return NextResponse.json({ error: "Không xuất được PDF hồ sơ đơn." }, { status: 500 });
  }
}
