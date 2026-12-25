import { normalizeOrderCode } from "@/lib/orderCode";
import type { Actor } from "../audit";
import { type Queryable, asActor } from "../db";
import { staffSeesRow } from "./assign";
import { NOT_FOUND, driverCanSeeOrder, iso, loadOrder, n, staff } from "./core";

// "Chuỗi người giữ hàng" for one order (security review 20/11/2026): every change of hands of its parcels
// and of the boxes that carried them, oldest first, from the append-only c_custody_moves. Used when goods go
// missing: it shows whose hands the parcel passed through and under which handover or trip.

const REASON: Record<string, string> = {
  declared: "Khách khai báo (hàng còn ở khách)",
  pickup: "Tài xế nhận hàng của khách",
  counter_dropoff: "Quầy nhận hàng khách mang tới",
  scan_to_own: "Nhân viên quét nhận việc",
  check_adjusted: "Cập nhật số kiện sau duyệt kiểm kho",
  agency_transfer: "Điều chuyển sang đại lý khác",
  box_created: "Tạo thùng",
  bag_created: "Tạo bao tổng (Master Bag)",
  ellie_handed: "Bàn giao chuyến quốc tế (hãng)",
  handover_driver_agency: "Tài xế bàn giao về kho đại lý",
  handover_agency_trip: "Kho bàn giao lên xe gom",
  handover_trip_partner: "Xe gom bàn giao cho trung chuyển",
  other: "Đổi người giữ",
};

export type CustodyMove = { subject: string; from: string; to: string; reason: string; handoverId: number | null; tripCode: string | null; at: string };

export async function custodyChain(q: Queryable, actor: Actor, code: string): Promise<CustodyMove[]> {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager", "staff", "driver"]);
  const o = await loadOrder(q, a, normalizeOrderCode(code));
  if (!staffSeesRow(a, o)) throw NOT_FOUND();
  if (a.role === "driver" && !(await driverCanSeeOrder(q, a, o))) throw NOT_FOUND();
  // Blind count protection: never leak declared parcel codes/counts to warehouse staff before/during counting!
  if (a.role === "staff" && ["received", "checking"].includes(String(o.status))) return [];
  const rows = (await q.query<Record<string, unknown>>(
    `select m.subject, m.from_kind, m.to_kind, m.reason, m.handover_id, m.trip_code, m.at, fu.name as from_name, tu.name as to_name
       from c_custody_moves m
       left join staff_users fu on fu.id = m.from_user_id
       left join staff_users tu on tu.id = m.to_user_id
      where m.subject in (select 'parcel:' || code from c_parcels where order_code = $1)
         or m.subject in (select 'box:' || box_code from c_box_items where order_code = $1)
      order by m.at, m.id`, [o.code],
  )).rows;
  const who = (kind: unknown, name: unknown) => (kind === "customer" ? "Khách" : kind === null || kind === undefined ? "—" : String(name ?? "Nhân viên"));
  return rows.map((r) => ({
    subject: String(r.subject).replace(/^(parcel|box):/, (_, t: string) => (t === "box" ? "Thùng " : "Kiện ")),
    from: who(r.from_kind, r.from_name),
    to: who(r.to_kind, r.to_name),
    reason: REASON[String(r.reason)] ?? String(r.reason),
    handoverId: r.handover_id === null ? null : n(r.handover_id),
    tripCode: r.trip_code === null ? null : String(r.trip_code),
    at: iso(r.at)!,
  }));
}
