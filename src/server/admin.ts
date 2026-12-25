import { ServiceError, audit, requireRole, type Actor } from "./audit";
import { asActor, DEFAULT_SETTINGS, getSettings, num, type Db, type Queryable } from "./db";
import { listOrders, type OrderRow } from "./orders";

/* -------------------------------------------------------------- pricing */

export type AdminCountry = {
  code: string;
  nameVi: string;
  nameEn: string;
  active: boolean;
  minPriceVnd: number;
  tiers: { fromHalfKg: number; toHalfKg: number | null; perKgVnd: number }[];
};

export async function listCountriesAdmin(q: Queryable): Promise<AdminCountry[]> {
  const cs = await q.query<{ code: string; name_vi: string; name_en: string; active: boolean; min_price_vnd: number }>("select * from countries order by name_vi");
  const ts = await q.query<{ country_code: string; from_half_kg: number; to_half_kg: number | null; per_kg_vnd: number }>("select * from rate_tiers order by country_code, from_half_kg");
  return cs.rows.map((c) => ({
    code: c.code,
    nameVi: c.name_vi,
    nameEn: c.name_en,
    active: c.active,
    minPriceVnd: Number(c.min_price_vnd),
    tiers: ts.rows.filter((t) => t.country_code === c.code).map((t) => ({ fromHalfKg: Number(t.from_half_kg), toHalfKg: t.to_half_kg === null ? null : Number(t.to_half_kg), perKgVnd: Number(t.per_kg_vnd) })),
  }));
}

export async function saveCountry(db: Db, actor: Actor, c: { code: string; nameVi: string; nameEn: string; active: boolean; minPriceVnd: number }) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  const code = c.code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new ServiceError("Mã nước gồm 2 chữ cái (ví dụ US, JP).");
  if (!c.nameVi.trim() || !c.nameEn.trim()) throw new ServiceError("Nhập tên nước bằng tiếng Việt và tiếng Anh.");
  if (!Number.isInteger(c.minPriceVnd) || c.minPriceVnd < 0) throw new ServiceError("Giá tối thiểu phải là số nguyên VND không âm.");
  await db.query(
    `insert into countries (code, name_vi, name_en, active, min_price_vnd) values ($1,$2,$3,$4,$5)
     on conflict (code) do update set name_vi = excluded.name_vi, name_en = excluded.name_en, active = excluded.active, min_price_vnd = excluded.min_price_vnd`,
    [code, c.nameVi.trim(), c.nameEn.trim(), c.active, c.minPriceVnd],
  );
  await audit(db, admin, "pricing.country_saved", null, "success", { code, active: c.active, minPriceVnd: c.minPriceVnd });
}

// Tiers must be contiguous half-kilogram ranges starting at 0.5 kg; only the last may be open-ended.
export function validateTiers(tiers: { fromHalfKg: number; toHalfKg: number | null; perKgVnd: number }[]): string | null {
  if (tiers.length === 0) return "Cần ít nhất một bậc giá.";
  const sorted = [...tiers].sort((a, b) => a.fromHalfKg - b.fromHalfKg);
  if (sorted[0].fromHalfKg !== 1) return "Bậc đầu tiên phải bắt đầu từ 0,5 kg.";
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    if (!Number.isInteger(t.perKgVnd) || t.perKgVnd <= 0) return "Đơn giá phải là số nguyên VND lớn hơn 0.";
    if (t.toHalfKg !== null && t.toHalfKg < t.fromHalfKg) return "Cân đến phải lớn hơn hoặc bằng cân từ.";
    const last = i === sorted.length - 1;
    if (!last && t.toHalfKg === null) return "Chỉ bậc cuối cùng được để trống \"đến\".";
    if (!last && sorted[i + 1].fromHalfKg !== (t.toHalfKg as number) + 1) return "Các bậc phải liền nhau, không chồng lên nhau và không bỏ trống khoảng nào.";
  }
  return null;
}

export async function saveTiers(db: Db, actor: Actor, countryCode: string, tiers: { fromHalfKg: number; toHalfKg: number | null; perKgVnd: number }[]) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  const err = validateTiers(tiers);
  if (err) throw new ServiceError(err);
  await db.transaction(async (tx) => {
    const c = await tx.query("select 1 from countries where code = $1", [countryCode]);
    if (c.rows.length === 0) throw new ServiceError("Không tìm thấy nước.");
    await tx.query("delete from rate_tiers where country_code = $1", [countryCode]);
    for (const t of tiers) {
      await tx.query("insert into rate_tiers (country_code, from_half_kg, to_half_kg, per_kg_vnd) values ($1,$2,$3,$4)", [countryCode, t.fromHalfKg, t.toHalfKg, t.perKgVnd]);
    }
    await tx.query("update settings set value = 'false'::jsonb, updated_at = now() where key = 'pricing_is_sample'");
    await audit(tx, admin, "pricing.tiers_saved", null, "success", { countryCode, tiers });
  });
}

/* ------------------------------------------------------------- settings */

const NUMBER_KEYS = [
  "volumetric_divisor", "packaging_fee_vnd", "confirm_threshold_vnd", "min_receive_photos", "min_discrepancy_photos", "min_pack_videos",
  "max_upload_mb", "max_video_seconds", "lookup_max_failures", "lookup_lock_minutes", "session_hours", "attention_awaiting_hours", "attention_received_hours",
];
const TEXT_KEYS = ["warehouse_address", "warehouse_instructions_vi", "warehouse_instructions_en", "payment_instructions_vi", "payment_instructions_en", "contact_phone", "contact_email"];

export async function saveSettings(db: Db, actor: Actor, values: Record<string, string>) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  const changed: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(values)) {
    if (NUMBER_KEYS.includes(key)) {
      const v = Number(raw);
      if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) throw new ServiceError(`Giá trị không hợp lệ cho ${key}.`);
      if (key === "volumetric_divisor" && v < 1000) throw new ServiceError("Số chia thể tích phải từ 1000 trở lên.");
      if (key === "min_pack_videos" && v < 1) throw new ServiceError("Cần ít nhất 1 video đóng gói (quyết định C-03).");
      changed[key] = v;
    } else if (TEXT_KEYS.includes(key)) {
      changed[key] = raw.trim().slice(0, 2000);
    }
  }
  await db.transaction(async (tx) => {
    for (const [key, value] of Object.entries(changed)) {
      await tx.query("insert into settings (key, value) values ($1,$2) on conflict (key) do update set value = excluded.value, updated_at = now()", [key, JSON.stringify(value)]);
    }
    await audit(tx, admin, "settings.saved", null, "success", changed);
  });
}

export async function publicSettings(q: Queryable) {
  const s = await getSettings(q);
  const pick = (k: string) => (typeof s[k] === "string" ? (s[k] as string) : "");
  return {
    warehouseAddress: pick("warehouse_address"),
    warehouseInstructionsVi: pick("warehouse_instructions_vi"),
    warehouseInstructionsEn: pick("warehouse_instructions_en"),
    paymentInstructionsVi: pick("payment_instructions_vi"),
    paymentInstructionsEn: pick("payment_instructions_en"),
    contactPhone: pick("contact_phone"),
    contactEmail: pick("contact_email"),
    maxUploadMb: num(s, "max_upload_mb"),
    maxVideoSeconds: num(s, "max_video_seconds"),
  };
}

export { DEFAULT_SETTINGS };

/* ------------------------------------------------------------ categories */

export async function saveCategory(db: Db, actor: Actor, c: { id?: number; nameVi: string; nameEn: string; active: boolean }) {
  db = asActor(db, actor);
  const admin = requireRole(actor, ["admin"]);
  if (!c.nameVi.trim() || !c.nameEn.trim()) throw new ServiceError("Nhập tên nhóm bằng tiếng Việt và tiếng Anh.");
  if (c.id) await db.query("update categories set name_vi = $1, name_en = $2, active = $3 where id = $4", [c.nameVi.trim(), c.nameEn.trim(), c.active, c.id]);
  else await db.query("insert into categories (name_vi, name_en, active) values ($1,$2,$3)", [c.nameVi.trim(), c.nameEn.trim(), c.active]);
  await audit(db, admin, "catalog.category_saved", null, "success", c);
}

/* ------------------------------------------------------------- customers */

// Customers have no accounts (R-03); a "customer" is identified by the sender's phone (B-12).
export async function listCustomers(q: Queryable, search = "") {
  const args: unknown[] = [];
  let where = "";
  if (search.trim()) {
    args.push(`%${search.trim().toLowerCase()}%`);
    where = "where lower(sender_name) like $1 or sender_phone_norm like $1 or lower(sender_email) like $1";
  }
  const { rows } = await q.query<{ phone: string; name: string; email: string; orders: number; last_at: unknown }>(
    `select sender_phone_norm as phone,
       (array_agg(sender_name order by created_at desc))[1] as name,
       (array_agg(sender_email order by created_at desc))[1] as email,
       count(*)::int as orders, max(created_at) as last_at
     from orders ${where} group by sender_phone_norm order by max(created_at) desc limit 500`,
    args,
  );
  return rows.map((r) => ({ phone: r.phone, name: r.name, email: r.email, orders: Number(r.orders), lastAt: r.last_at instanceof Date ? r.last_at.toISOString() : String(r.last_at) }));
}

/* ------------------------------------------------------------- dashboard */

export async function dashboard(q: Queryable) {
  const all: OrderRow[] = await listOrders(q);
  const s = await getSettings(q);
  const now = Date.now();
  const hours = (iso: string) => (now - new Date(iso).getTime()) / 3600000;
  const byLabel: Record<string, number> = {};
  for (const o of all) byLabel[o.label] = (byLabel[o.label] ?? 0) + 1;

  const attention: { code: string; text: string; tone: "danger" | "warning"; label: OrderRow["label"] }[] = [];
  for (const o of all) {
    if (o.hasProblem) attention.push({ code: o.code, text: "Có sự cố đang mở", tone: "danger", label: o.label });
    else if (o.label === "awaiting_confirmation" && hours(o.updatedAt) > num(s, "attention_awaiting_hours")) attention.push({ code: o.code, text: `Chờ khách xác nhận giá quá ${num(s, "attention_awaiting_hours")} giờ`, tone: "warning", label: o.label });
    else if (o.label === "received" && hours(o.updatedAt) > num(s, "attention_received_hours")) attention.push({ code: o.code, text: `Đã nhận nhưng chưa kiểm quá ${num(s, "attention_received_hours")} giờ`, tone: "warning", label: o.label });
  }
  const pendingVerify = await q.query<{ code: string }>("select code from orders where quote_state = 'confirmed' and confirmation_verified_at is null and stage = 'processed'");
  for (const r of pendingVerify.rows) {
    const o = all.find((x) => x.code === r.code);
    if (o) attention.push({ code: o.code, text: "Khách đã xác nhận giá online, cần admin xác minh lại", tone: "warning", label: o.label });
  }

  const days = 14;
  const trend = await q.query<{ d: string; n: number }>(
    `select to_char(date_trunc('day', created_at at time zone 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD') as d, count(*)::int as n
     from orders where created_at > now() - interval '${days} days' group by 1 order by 1`,
  );
  const series: { label: string; value: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(now - i * 86400000);
    const key = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(day);
    const label = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit" }).format(day);
    series.push({ label, value: Number(trend.rows.find((r) => r.d === key)?.n ?? 0) });
  }

  return {
    total: all.length,
    inProcess: all.filter((o) => ["received", "inspecting", "awaiting_confirmation", "price_final", "paid"].includes(o.label)).length,
    dispatched: all.filter((o) => o.label === "dispatched" || o.label === "completed").length,
    problems: all.filter((o) => o.hasProblem).length,
    byLabel,
    attention,
    trend: series,
    recent: all.slice(0, 6),
    pricingIsSample: s.pricing_is_sample === true,
  };
}
