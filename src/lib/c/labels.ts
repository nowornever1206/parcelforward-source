// Vietnamese labels for the consolidation flow. Shared by server and screens (no server imports here).
import { ceilToHalfKg } from "@/lib/weight";

export type CStatus =
  | "draft" | "declared" | "picked_up" | "received" | "checking" | "blocked" | "checked"
  | "boxed" | "in_trip" | "handed" | "delivered" | "refused" | "cancelled";

export const C_STATUS: Record<CStatus, { vi: string; tone: "info" | "warning" | "danger" | "success" | "primary" | undefined }> = {
  draft: { vi: "Chờ khách khai", tone: undefined },
  declared: { vi: "Khách đã khai, chờ gom", tone: "info" },
  picked_up: { vi: "Tài xế đã nhận", tone: "info" },
  received: { vi: "Đã về kho đại lý", tone: "info" },
  checking: { vi: "Đang kiểm", tone: "warning" },
  blocked: { vi: "Bị chặn: lệch số lượng", tone: "danger" },
  checked: { vi: "Đã kiểm, chờ đóng thùng", tone: "primary" },
  boxed: { vi: "Đã vào thùng", tone: "primary" },
  in_trip: { vi: "Trên chuyến gom", tone: "info" },
  handed: { vi: "Đã giao trung chuyển", tone: "success" },
  delivered: { vi: "Đã giao người nhận", tone: "success" },
  refused: { vi: "Người nhận từ chối", tone: "danger" },
  cancelled: { vi: "Đã hủy", tone: undefined },
};

/** Staff label for an order (unit 06): "declared" covers three steps of the quote, each gets its own words. */
export function orderStatusVi(o: { status: CStatus; quoted_at?: unknown; quote_confirmed_at?: unknown; send_mode?: unknown }): string {
  if (o.status !== "declared") return C_STATUS[o.status]?.vi ?? o.status;
  if (o.quoted_at === null || o.quoted_at === undefined) return "Khách đã khai, chờ báo giá";
  if (o.quote_confirmed_at === null || o.quote_confirmed_at === undefined) return "Đã báo giá, chờ khách đồng ý";
  return o.send_mode === "dropoff" ? "Khách đã chốt, chờ mang hàng tới" : "Khách đã chốt, chờ tài xế lấy";
}

/* What the CUSTOMER reads for a status, where the staff wording above would mislead or sound internal.
   Statuses not listed read the same for staff and customers. */
export const C_STATUS_CUSTOMER: Partial<Record<CStatus, string>> = {
  draft: "Chờ bạn khai thông tin hàng",
  checking: "Đại lý đang kiểm hàng",
  blocked: "Đại lý đang kiểm lại số kiện, số món",
  in_trip: "Đang trên xe gom",
  handed: "Đã chuyển cho đơn vị vận chuyển, đang tới người nhận",
};

/** Customer wording for a status. A status text already written for the customer (it differs from the
 *  staff label, e.g. "Đã giao hãng, đang bay..." or the quote steps) is kept as it is. */
export function customerStatusText(status: CStatus, statusVi: string): string {
  return statusVi === C_STATUS[status]?.vi ? C_STATUS_CUSTOMER[status] ?? statusVi : statusVi;
}

export const BOX_STATUS: Record<string, string> = {
  open: "Đang đóng",
  sealed: "Đã niêm phong",
  held: "Bị giữ (thiếu khi bàn giao)",
  in_trip: "Trên chuyến",
  handed: "Đã giao trung chuyển",
};

export const INCIDENT_TYPE: Record<string, string> = {
  damaged: "Hư hỏng",
  missing: "Thiếu hàng",
  wrong: "Nhầm đơn",
  refused: "Người nhận từ chối",
  seal_mismatch: "Lệch số niêm phong",
  count_mismatch: "Lệch số lượng",
  other: "Khác",
};

export const HANDOVER_KIND: Record<string, string> = {
  customer_driver: "Khách → Tài xế",
  customer_agency: "Khách → Kho đại lý (tự mang tới)",
  driver_agency: "Tài xế → Kho đại lý",
  agency_trip: "Kho đại lý → Xe gom",
  trip_partner: "Xe gom → Trung chuyển",
};

/** Where an incident happened ("Khâu"). The stage column holds an order status, a box/bag status or a
 *  handover kind, depending on who opened it. */
export function incidentStageVi(stage: string | null | undefined): string {
  if (!stage) return "—";
  return HANDOVER_KIND[stage] ?? C_STATUS[stage as CStatus]?.vi ?? BOX_STATUS[stage] ?? stage;
}

export const ROLE_VI: Record<string, string> = {
  admin: "Chủ hệ thống",
  manager: "Quản lý đại lý",
  staff: "Nhân viên kho",
  driver: "Tài xế",
  partner: "Đối tác trung chuyển",
};

export const COD_STAGE: Record<string, string> = {
  collected: "Trung chuyển đã thu",
  remitted_to_owner: "Trung chuyển đã nộp chủ hệ thống",
  paid_to_agency: "Chủ hệ thống đã chuyển đại lý",
  paid_to_customer: "Đại lý đã trả khách",
};

export function parcelCode(orderCode: string, seq: number): string {
  return `${orderCode}-P${seq}`;
}

// Billable weight of a box: the larger of actual and volumetric, rounded up to 0.5 kg.
export function boxBillableKg(kg: number, l: number, w: number, h: number, divisor: number): number {
  // ceilToHalfKg ignores float noise: 35.2 x 25 x 62.5 / 5000 is 11.000000000000002, which must bill 11 kg, not 11.5.
  const vol = (l * w * h) / divisor;
  return ceilToHalfKg(Math.max(kg, Number.isFinite(vol) ? vol : 0));
}

/* The five stages an order goes through, for progress bars and the customer timeline. */
export const C_STAGES = ["Khai báo", "Nhận hàng", "Đóng thùng", "Đang vận chuyển", "Giao xong"] as const;

/** Index of the stage reached (0 to 4), or -1 for a cancelled order. Blocked and refused stay on their stage.
 *  "handed" only means the transfer partner (or Ellie) has the goods: still on the way, not delivered. */
export function cStageOf(status: CStatus): number {
  switch (status) {
    case "cancelled": return -1;
    case "draft": case "declared": return 0;
    case "picked_up": case "received": case "checking": case "blocked": case "checked": return 1;
    case "boxed": return 2;
    case "in_trip": case "handed": return 3;
    case "delivered": case "refused": return 4;
  }
}
