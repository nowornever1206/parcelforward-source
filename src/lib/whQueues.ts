import type { IconName } from "@/components/icons/Icon";
import type { Stage } from "./lifecycle";
import type { OrderLabel } from "./status";

type Row = { stage: Stage; label: OrderLabel; hasProblem: boolean };

// Warehouse work queues, shared by the warehouse home page and the order list filters.
export const WH_QUEUES: { key: string; title: string; icon: IconName; tone: string; test: (o: Row) => boolean }[] = [
  { key: "created", title: "Dự kiến đến", icon: "file", tone: "created", test: (o) => o.stage === "created" },
  { key: "received", title: "Đã nhận, chờ kiểm", icon: "inbox", tone: "received", test: (o) => o.stage === "received" },
  { key: "inspecting", title: "Đang kiểm & đóng gói", icon: "search", tone: "inspecting", test: (o) => o.stage === "inspecting" },
  { key: "ready", title: "Chờ gửi (đã thanh toán)", icon: "plane", tone: "dispatched", test: (o) => o.label === "paid" },
  { key: "problem", title: "Có vấn đề", icon: "alert", tone: "problem", test: (o) => o.hasProblem },
];
