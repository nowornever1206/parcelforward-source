import { ServiceError, type Actor } from "../audit";
import { DEFAULT_SETTINGS, getSettings, num, type Db, type Queryable, asActor } from "../db";
import { run, staff } from "./core";

// Consolidation settings screen (plan H1.2). Values live in the shared settings table and every rule
// reads them at the moment it runs, so the dashboard warnings follow a change immediately.

export type CSettingDef = { key: string; group: string; label: string; unit: string; description: string; min: number; max: number; bool?: true };

export const C_SETTING_DEFS: CSettingDef[] = [
  { key: "c_sla_declare_hours", group: "Định mức thời gian", label: "Chờ khách khai", unit: "giờ", min: 1, max: 720, description: "Cảnh báo khi khách chưa khai quá số giờ này." },
  { key: "c_sla_pickup_hours", group: "Định mức thời gian", label: "Chờ tài xế lấy hàng", unit: "giờ", min: 1, max: 720, description: "Cảnh báo khi tài xế chưa lấy hàng." },
  { key: "c_sla_handover_minutes", group: "Định mức thời gian", label: "Phiếu bàn giao chờ xác nhận", unit: "phút", min: 1, max: 1440, description: "Cảnh báo khi bên nhận chưa xác nhận." },
  { key: "c_sla_check_hours", group: "Định mức thời gian", label: "Hàng về kho chờ kiểm", unit: "giờ", min: 1, max: 720, description: "Cảnh báo khi hàng về kho chưa kiểm." },
  { key: "c_sla_blocked_hours", group: "Định mức thời gian", label: "Đơn bị chặn chờ quản lý gỡ", unit: "giờ", min: 1, max: 720, description: "Cảnh báo khi quản lý chưa gỡ chặn." },
  { key: "c_sla_boxed_hours", group: "Định mức thời gian", label: "Đã kiểm chờ đóng thùng", unit: "giờ", min: 1, max: 720, description: "Cảnh báo khi đơn đã kiểm chưa vào thùng." },
  { key: "c_sla_transit_hours", group: "Định mức thời gian", label: "Đang trung chuyển / giao hàng", unit: "giờ", min: 1, max: 720, description: "Cảnh báo khi đơn trên đường chưa giao xong." },
  { key: "c_sla_cod_days", group: "Định mức thời gian", label: "Thu hộ chưa nộp về", unit: "ngày", min: 1, max: 90, description: "Báo quá hạn khi tiền thu hộ chưa nộp về." },
  { key: "session_remember_days", group: "Bảo mật & Phiên", label: "Thời hạn ghi nhớ đăng nhập", unit: "ngày", min: 1, max: 90, description: "Khi người dùng chọn Ghi nhớ đăng nhập." },
  { key: "c_weight_tolerance_pct", group: "Kiểm hàng và tiền", label: "Lệch cân cho phép", unit: "%", min: 0, max: 100, description: "Lệch quá mức này thì cảnh báo, không chặn." },
  { key: "c_box_max_kg", group: "Kiểm hàng và tiền", label: "Cân tối đa mỗi thùng", unit: "kg", min: 1, max: 1000, description: "Dùng cho gợi ý xếp thùng." },
  { key: "c_cod_cap_vnd", group: "Kiểm hàng và tiền", label: "Trần tiền thu hộ", unit: "₫", min: 0, max: 1_000_000_000, description: "Vượt mức thì quản lý duyệt. 0 = không giới hạn." },
  { key: "c_link_days", group: "Link khách", label: "Hạn link khai báo", unit: "ngày", min: 1, max: 90, description: "Link chưa khai hết hạn sau số ngày này." },
  { key: "c_code_max_failures", group: "Link khách", label: "Số lần nhập sai mã nhận hàng", unit: "lần", min: 1, max: 20, description: "Sai quá số lần này thì tạm khóa, báo đại lý." },
  { key: "c_code_lock_minutes", group: "Link khách", label: "Thời gian tạm khóa", unit: "phút", min: 1, max: 1440, description: "Thời gian chờ trước khi được thử lại." },
  { key: "c_media_retention_days", group: "Lưu trữ", label: "Giữ ảnh/video đơn đã giao", unit: "ngày", min: 30, max: 3650, description: "Quá hạn thì xóa tệp; giữ nếu có sự cố." },
  { key: "c_export_daily_cap", group: "Bảo mật & Phiên", label: "Số lần xuất dữ liệu mỗi ngày", unit: "lần", min: 1, max: 500, description: "Giới hạn mỗi tài khoản, theo giờ Việt Nam." },
  { key: "c_transfer_enabled", group: "Điều chuyển đại lý", label: "Cho phép điều chuyển đơn sang đại lý khác", unit: "bật/tắt", min: 0, max: 1, bool: true, description: "Chuyển đơn chưa đóng thùng, cần lý do." },
];

const LABEL_ERROR: Record<string, string> = { c_link_days: "Hạn link" };

export async function consolidationSettings(q: Queryable, actor: Actor) {
  q = asActor(q, actor);
  staff(actor, ["admin"]);
  const s = await getSettings(q);
  return C_SETTING_DEFS.map((d) => ({ ...d, value: num(s, d.key), defaultValue: Number(DEFAULT_SETTINGS[d.key]) }));
}

export async function saveConsolidationSettings(db: Db, actor: Actor, values: Record<string, string>) {
  db = asActor(db, actor);
  const a = staff(actor, ["admin"]);
  const parsed: [CSettingDef, number][] = [];
  for (const [key, raw] of Object.entries(values)) {
    const d = C_SETTING_DEFS.find((x) => x.key === key);
    if (!d) throw new ServiceError(`Không có cài đặt ${key}.`);
    const v = Number(String(raw).replace(/[.\s]/g, ""));
    const name = LABEL_ERROR[key] ?? d.label;
    if (!String(raw).trim() || !Number.isInteger(v)) throw new ServiceError(`${name}: phải là số nguyên.`);
    if (v < d.min || v > d.max) throw new ServiceError(`${name}: từ ${d.min.toLocaleString("vi-VN")} đến ${d.max.toLocaleString("vi-VN")} ${d.unit}.`);
    parsed.push([d, v]);
  }
  return run(db, a, "c.settings.saved", null, async (tx) => {
    const s = await getSettings(tx);
    const changes = parsed.filter(([d, v]) => num(s, d.key) !== v).map(([d, v]) => ({ key: d.key, from: num(s, d.key), to: v }));
    if (!changes.length) throw new ServiceError("Không có gì thay đổi.");
    for (const c of changes) {
      await tx.query("insert into settings (key, value) values ($1,$2) on conflict (key) do update set value = excluded.value, updated_at = now()", [c.key, JSON.stringify(c.to)]);
    }
    return { changes };
  }, (r) => r);
}
