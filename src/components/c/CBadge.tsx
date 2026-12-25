import { Badge } from "@/components/ui";
import { C_STATUS, type CStatus } from "@/lib/c/labels";

export function CStatusBadge({ status, label }: { status: string; label?: string }) {
  const s = C_STATUS[status as CStatus];
  return <Badge tone={s?.tone}>{label ?? s?.vi ?? status}</Badge>;
}

export const vnd = (v: number) => `${v.toLocaleString("vi-VN")} ₫`;
export const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
