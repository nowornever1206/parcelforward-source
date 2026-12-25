import type { Metadata } from "next";
import QRCode from "qrcode";
import { Suspense } from "react";
import { orderDetail } from "@/server/c/orders";
import { getDb } from "@/server/db";
import { requirePageUser } from "@/server/session";
import { PrintButton } from "../../PrintButton";

export const metadata: Metadata = { title: "Bill gửi hàng" };

const vnd = (v: number) => `${v.toLocaleString("vi-VN")} ₫`;

// Plan 09 R4 (sơ đồ NV xử lý đơn B6): receipt handed to the customer. Codes, counts and money only:
// no name, phone or address, so a lost or photographed bill exposes nobody.
export default function BillPage({ params }: PageProps<"/print/c/bill/[code]">) {
  return (
    <Suspense fallback={null}>
      <Bill params={params} />
    </Suspense>
  );
}

async function Bill({ params }: { params: Promise<{ code: string }> }) {
  const user = await requirePageUser(["admin", "manager", "staff"]);
  const o = await orderDetail(await getDb(), user, decodeURIComponent((await params).code)).catch(() => null);
  if (!o) return <p>Không tìm thấy đơn.</p>;
  const qr = await QRCode.toString(o.code, { type: "svg", margin: 0, errorCorrectionLevel: "M" });
  const parcels = o.checked?.parcels ?? o.declared?.parcels ?? o.parcels.length;
  const kg = o.checked?.weightKg ?? o.declared?.weightKg ?? null;
  const rows: [string, string][] = [
    ["Mã đơn", o.code],
    ["Ngày tạo", new Date(o.createdAt).toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })],
    ["Tuyến", o.route.name],
    ["Đại lý", `ĐL ${o.agency.code}`],
    ["Cách gửi", o.sendMode === "dropoff" ? "Khách mang tới đại lý" : "Tài xế lấy tại nhà"],
    ...(o.intl ? [["Nước nhận", o.intl.countryVi || "—"], ["Mã vận đơn", o.intl.ellieTracking ?? "Chưa có"]] as [string, string][] : []),
    ["Số kiện", String(parcels)],
    ["Cân nặng", kg === null ? "—" : `${kg} kg${o.checked ? " (cân tại kho)" : " (khách khai)"}`],
    ["Cước", o.feeVnd === null ? "Chưa chốt" : vnd(o.feeVnd)],
    ["Người trả cước", o.payer === "receiver" ? "Người nhận" : o.payer === "sender" ? "Người gửi" : "—"],
    ...(o.intl ? [] : [["Thu hộ", o.codVnd ? vnd(o.codVnd) : "Không"]] as [string, string][]),
  ];
  return (
    <div className="print-page">
      <style>{"@page { size: A5; margin: 10mm; }"}</style>
      <PrintButton />
      <div className="label label-a4" data-testid="bill">
        <div className="label-code">BILL GỬI HÀNG</div>
        <div className="label-qr" dangerouslySetInnerHTML={{ __html: qr }} />
        <table className="small" style={{ width: "100%" }}>
          <tbody>{rows.map(([k, v]) => <tr key={k}><td>{k}</td><td className="mono"><strong>{v}</strong></td></tr>)}</tbody>
        </table>
        <div className="label-line">Mã kiện: <span className="mono">{o.parcels.map((p) => p.code).join(", ")}</span></div>
        <div className="label-line tiny">Bill không ghi tên, số điện thoại, địa chỉ. Tra cứu đơn qua link đại lý đã gửi cho bạn.</div>
      </div>
    </div>
  );
}
