import type { OrderLabel } from "./status";

// The approved four-dimension lifecycle (N-09): stage, quote state, payment state, incidents.
export type Stage = "created" | "received" | "inspecting" | "processed" | "dispatched" | "completed" | "cancelled";
export type QuoteState = "estimated" | "awaiting_confirmation" | "confirmed" | "not_required" | "rejected";
export type PaymentState = "unpaid" | "partial" | "paid" | "overpaid";

export function paymentState(paidVnd: number, priceVnd: number | null): PaymentState {
  if (paidVnd <= 0) return "unpaid";
  if (priceVnd === null || paidVnd < priceVnd) return "partial";
  return paidVnd === priceVnd ? "paid" : "overpaid";
}

export function priceIsFinal(q: QuoteState): boolean {
  return q === "confirmed" || q === "not_required";
}

// One of the ten display labels, derived from the dimensions. An open incident is shown as a
// separate "Problem" marker next to this label (N-09a: main label plus marker).
export function deriveLabel(stage: Stage, quote: QuoteState, payment: PaymentState): OrderLabel {
  switch (stage) {
    case "cancelled": return "cancelled";
    case "completed": return "completed";
    case "dispatched": return "dispatched";
    case "created": return "created";
    case "received": return "received";
    case "inspecting": return "inspecting";
    case "processed":
      if (!priceIsFinal(quote)) return "awaiting_confirmation";
      return payment === "paid" || payment === "overpaid" ? "paid" : "price_final";
  }
}

export type FinalizeFacts = {
  stage: Stage;
  itemsTotal: number;
  itemsInspected: number;
  parcelsTotal: number;
  parcelsMeasured: number;
  packVideos: number;
  minPackVideos: number;
  blockingIncidents: number;
};

// Conditions to finalize warehouse processing (C-03, N-01). Returns what is missing; empty = allowed.
export function finalizeBlockers(f: FinalizeFacts): string[] {
  const out: string[] = [];
  if (f.stage !== "inspecting") out.push("Đơn phải đang ở bước Đang kiểm & đóng gói");
  if (f.itemsInspected < f.itemsTotal) out.push("Chưa ghi kết quả kiểm cho mọi mặt hàng");
  if (f.parcelsMeasured < f.parcelsTotal) out.push("Chưa đo xong mọi kiện");
  if (f.packVideos < f.minPackVideos) out.push(`Cần ít nhất ${f.minPackVideos} video đóng gói`);
  if (f.blockingIncidents > 0) out.push("Có sự cố đang chặn (hàng thiếu, thừa, sai hoặc hàng cấm)");
  return out;
}

export type DispatchFacts = {
  stage: Stage;
  quote: QuoteState;
  paidVnd: number;
  priceVnd: number | null;
  packVideos: number;
  minPackVideos: number;
  carrier: string;
  tracking: string;
  blockingIncidents: number;
};

// The six dispatch conditions approved in C-08. Each entry: [label, met].
export function dispatchChecks(f: DispatchFacts): [string, boolean][] {
  return [
    ["Đã chốt xử lý kho", f.stage === "processed" || f.stage === "dispatched" || f.stage === "completed"],
    ["Giá đã chốt (khách xác nhận hoặc không cần xác nhận)", priceIsFinal(f.quote)],
    ["Đủ video đóng gói bắt buộc đã tải lên", f.packVideos >= f.minPackVideos],
    ["Có hãng vận chuyển và mã tracking", f.carrier.trim() !== "" && f.tracking.trim() !== ""],
    ["Đã thanh toán đủ (admin ghi nhận)", f.priceVnd !== null && f.priceVnd > 0 && f.paidVnd >= f.priceVnd],
    ["Không có sự cố chặn đang mở", f.blockingIncidents === 0],
  ];
}

export const BLOCKING_INCIDENT_TYPES = ["missing", "wrong", "extra", "prohibited"] as const;
export const INCIDENT_TYPES: Record<string, { vi: string; blocking: boolean }> = {
  missing: { vi: "Hàng thiếu", blocking: true },
  wrong: { vi: "Hàng sai", blocking: true },
  extra: { vi: "Hàng thừa", blocking: true },
  prohibited: { vi: "Hàng cấm", blocking: true },
  damaged: { vi: "Hàng hỏng", blocking: false },
  parcel_count: { vi: "Lệch số kiện", blocking: false },
  dispatch_failed: { vi: "Gửi thất bại / bị trả lại", blocking: false },
  other: { vi: "Khác", blocking: false },
};

export const STAGE_VI: Record<Stage, string> = {
  created: "Đã tạo",
  received: "Đã nhận tại kho",
  inspecting: "Đang kiểm & đóng gói",
  processed: "Đã chốt xử lý kho",
  dispatched: "Đã gửi đi",
  completed: "Hoàn tất",
  cancelled: "Đã hủy",
};
