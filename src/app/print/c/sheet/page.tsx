import type { Metadata } from "next";
import { Suspense } from "react";
import { requirePageUser } from "@/server/session";
import { PrintButton } from "../PrintButton";
import { chunk, parseLabelRequest } from "../labelParams";
import { resolveLabels } from "../labels";

export const metadata: Metadata = { title: "Tờ tem A4" };

const PER_PAGE = 21; // 3 columns × 7 rows on A4

// A4 sheet with many small labels: code + QR only. ?order=CODE (one label per parcel), ?box=CODE
// (external box code), both repeatable or comma-separated; ?copies=N repeats each label.
export default function LabelSheet({ searchParams }: PageProps<"/print/c/sheet">) {
  return (
    <Suspense fallback={null}>
      <Sheet searchParams={searchParams} />
    </Suspense>
  );
}

async function Sheet({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const sp = await searchParams;
  const labels = await resolveLabels(user, parseLabelRequest(sp));
  if (labels.length === 0) return <p style={{ padding: 16 }}>Không có tem nào để in (kiểm tra mã đơn/thùng).</p>;
  const qs = new URLSearchParams(Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => [k, x]))).toString();
  return (
    <div className="print-page">
      <style>{`@page { size: A4; margin: 8mm; }`}</style>
      <PrintButton other={`/print/c/show?${qs}`} otherLabel="Xem tem cỡ lớn để quét" />
      {chunk(labels, PER_PAGE).map((page, pi) => (
        <div key={pi} className="label-sheet" data-testid="label-sheet">
          {page.map((l, i) => (
            <div key={`${l.code}-${i}`} className="sheet-label">
              <div className="sheet-qr" dangerouslySetInnerHTML={{ __html: l.qr }} />
              <div className="sheet-code mono" data-testid="label-code">{l.code}</div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
