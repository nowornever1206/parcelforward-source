import type { Metadata } from "next";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui";
import { normalizeOrderCode } from "@/lib/orderCode";
import { publicSettings } from "@/server/admin";
import { getDb } from "@/server/db";
import { customerOrderCode } from "@/server/session";
import { DoneContent } from "./DoneContent";

export const metadata: Metadata = { title: "Đã gửi yêu cầu" };

export default function DonePage({ params }: PageProps<"/ship/done/[code]">) {
  return (
    <Suspense fallback={<div className="pub-wrap"><Skeleton height={320} /></div>}>
      <Loader params={params} />
    </Suspense>
  );
}

async function Loader({ params }: { params: Promise<{ code: string }> }) {
  const code = normalizeOrderCode(decodeURIComponent((await params).code));
  // Only the browser that created the order (or proved access with the sender phone) sees this page.
  if ((await customerOrderCode()) !== code) redirect(`/track?code=${encodeURIComponent(code)}`);
  const settings = await publicSettings(await getDb());
  // The QR holds only the order code; the warehouse scans it to open the order.
  const qrSvg = await QRCode.toString(code, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
  return (
    <DoneContent
      code={code}
      qrSvg={qrSvg}
      warehouse={{
        address: settings.warehouseAddress,
        instructionsVi: settings.warehouseInstructionsVi,
        instructionsEn: settings.warehouseInstructionsEn,
        phone: settings.contactPhone,
        email: settings.contactEmail,
      }}
    />
  );
}
