import type { Metadata } from "next";
import QRCode from "qrcode";
import { Suspense } from "react";
import { boxDetail } from "@/server/c/boxes";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { PrintButton } from "../../PrintButton";

export const metadata: Metadata = { title: "Tem thùng" };

// External box label: only the external code (no agency, no sender), so it can travel to the partner.
export default function BoxLabel({ params, searchParams }: PageProps<"/print/c/box/[code]">) {
  return (
    <Suspense fallback={null}>
      <Label params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Label({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager", "staff"]);
  const a4 = (await searchParams).size === "a4";
  const b = await boxDetail(await getDb(), user, decodeURIComponent((await params).code)).catch(() => null);
  if (!b) return <p>Không tìm thấy thùng.</p>;
  const qr = await QRCode.toString(b.extCode, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
  return (
    <div className="print-page">
      <style>{`@page { size: ${a4 ? "A4" : "100mm 150mm"}; margin: ${a4 ? "15mm" : "4mm"}; }`}</style>
      <PrintButton other={a4 ? `/print/c/box/${b.code}` : `/print/c/box/${b.code}?size=a4`} otherLabel={a4 ? "Khổ tem nhiệt 100×150" : "Khổ A4"} />
      <div className={`label ${a4 ? "label-a4" : ""}`}>
        <div className="label-qr" dangerouslySetInnerHTML={{ __html: qr }} />
        <div className="label-code mono">{b.extCode}</div>
        <div className="label-line">Tuyến: {b.routeName}</div>
        <div className="label-line">{b.totals.parcels} kiện{b.measure ? ` · ${b.measure.kg} kg` : ""}</div>
        <div className="label-line">Seal: {b.sealNo ?? "__________"}</div>
      </div>
    </div>
  );
}
