import type { Metadata } from "next";
import QRCode from "qrcode";
import { Suspense } from "react";
import { orderDetail } from "@/server/c/orders";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { PrintButton } from "../../PrintButton";

export const metadata: Metadata = { title: "Tem kiện" };

// One label per parcel (internal: used between the customer, the driver and the agency warehouse).
export default function ParcelLabels({ params, searchParams }: PageProps<"/print/c/order/[code]">) {
  return (
    <Suspense fallback={null}>
      <Labels params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Labels({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser(["admin", "manager", "staff"]);
  const a4 = (await searchParams).size === "a4";
  const o = await orderDetail(await getDb(), user, decodeURIComponent((await params).code)).catch(() => null);
  if (!o) return <p>Không tìm thấy đơn.</p>;
  const qrs = await Promise.all(o.parcels.map((p) => QRCode.toString(p.code, { type: "svg", margin: 0, errorCorrectionLevel: "M" })));
  return (
    <div className="print-page">
      <style>{`@page { size: ${a4 ? "A4" : "100mm 150mm"}; margin: ${a4 ? "15mm" : "4mm"}; }`}</style>
      <PrintButton other={a4 ? `/print/c/order/${o.code}` : `/print/c/order/${o.code}?size=a4`} otherLabel={a4 ? "Khổ tem nhiệt 100×150" : "Khổ A4"} />
      {o.parcels.map((p, i) => (
        <div key={p.code} className={`label ${a4 ? "label-a4" : ""}`}>
          <div className="label-qr" dangerouslySetInnerHTML={{ __html: qrs[i] }} />
          <div className="label-code mono">{p.code}</div>
          <div className="label-line">Kiện {i + 1}/{o.parcels.length} · đơn {o.code}</div>
          <div className="label-line">Tuyến: {o.route.name}</div>
        </div>
      ))}
    </div>
  );
}
