import type { IconName } from "@/components/icons/Icon";

// The ten display labels the Product Owner proposed (OP-01). Under the approved four-dimension
// lifecycle (N-09) these labels are *derived* for display from stage, quote state, payment state
// and incidents. Colour is never the only signal: each label also has an icon and a text.
export type OrderLabel =
  | "created"
  | "received"
  | "inspecting"
  | "awaiting_confirmation"
  | "price_final"
  | "paid"
  | "dispatched"
  | "completed"
  | "problem"
  | "cancelled";

export const ORDER_LABELS: OrderLabel[] = [
  "created",
  "received",
  "inspecting",
  "awaiting_confirmation",
  "price_final",
  "paid",
  "dispatched",
  "completed",
  "problem",
  "cancelled",
];

export const STATUS_META: Record<OrderLabel, { vi: string; en: string; icon: IconName }> = {
  created: { vi: "Đã tạo", en: "Created", icon: "file" },
  received: { vi: "Đã nhận tại kho", en: "Received at warehouse", icon: "inbox" },
  inspecting: { vi: "Đang kiểm & đóng gói", en: "Inspecting & packing", icon: "search" },
  awaiting_confirmation: { vi: "Chờ xác nhận giá", en: "Awaiting price confirmation", icon: "clock" },
  price_final: { vi: "Đã chốt giá", en: "Price finalized", icon: "tag" },
  paid: { vi: "Đã thanh toán", en: "Paid", icon: "credit-card" },
  dispatched: { vi: "Đã gửi đi", en: "Dispatched", icon: "plane" },
  completed: { vi: "Hoàn tất", en: "Completed", icon: "check-circle" },
  problem: { vi: "Có vấn đề", en: "Problem", icon: "alert" },
  cancelled: { vi: "Đã hủy", en: "Cancelled", icon: "x-circle" },
};

export type Lang = "vi" | "en";

export function statusLabel(label: OrderLabel, lang: Lang = "vi"): string {
  return STATUS_META[label][lang];
}

// Position of each label on the normal path, used by the customer progress timeline.
export const PATH: OrderLabel[] = [
  "created",
  "received",
  "inspecting",
  "awaiting_confirmation",
  "price_final",
  "paid",
  "dispatched",
  "completed",
];

export function pathIndex(label: OrderLabel): number {
  const i = PATH.indexOf(label);
  return i < 0 ? 0 : i;
}
