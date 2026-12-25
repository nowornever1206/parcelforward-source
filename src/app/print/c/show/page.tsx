import type { Metadata } from "next";
import { Suspense } from "react";
import { requirePageUser } from "@/server/session";
import { parseLabelRequest } from "../labelParams";
import { resolveLabels } from "../labels";

export const metadata: Metadata = { title: "Tem cỡ lớn" };

// Large on-screen label (code + QR only) so another phone can scan it straight off this screen.
// Same parameters as the A4 sheet; each label fills one screen, swipe/scroll to the next.
export default function LabelShow({ searchParams }: PageProps<"/print/c/show">) {
  return (
    <Suspense fallback={null}>
      <Show searchParams={searchParams} />
    </Suspense>
  );
}

async function Show({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager", "staff", "driver"]);
  const labels = await resolveLabels(user, { ...parseLabelRequest(await searchParams), copies: 1 });
  if (labels.length === 0) return <p style={{ padding: 16 }}>Không có tem nào (kiểm tra mã đơn/thùng).</p>;
  return (
    <div className="print-page">
      {labels.map((l, i) => (
        <section key={l.code} className="show-label" aria-label={`Tem ${l.code}`}>
          <div className="show-qr" dangerouslySetInnerHTML={{ __html: l.qr }} />
          <div className="show-code mono" data-testid="label-code">{l.code}</div>
          {labels.length > 1 ? <div className="small">{i + 1}/{labels.length}</div> : null}
        </section>
      ))}
    </div>
  );
}
