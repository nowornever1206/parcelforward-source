import { ServiceError, type Actor } from "../audit";
import type { Queryable } from "../db";
import { activePriceTable, lookupZone } from "./lists";
import { allRoutes } from "../c/dashboard";
import { NOT_FOUND, loadOrder, n, staff } from "../c/core";
import { staffSeesRow } from "../c/assign";
import { isOwner } from "../c/pii";

// Plan 10 P2/P3 (first cut, branch feat/ellie-price-calc): what Ellie charges the agency for a shipment, from the
// ACTIVE imported price list. A reference for the person who types the quote, not the quote itself.
//
// Rules, as written on the sheets (and the assumptions where the sheet does not say; each answer lists the ones
// it used, so nothing is silently guessed):
//  - Weight of a parcel = max(actual, L×W×H / divisor of the sheet). Divisor from the sheet's notes (meta).
//  - Step tables (most air services): the shipment weight is rounded UP to the next step row of the sheet (0.5 kg
//    steps, 0.1 kg for bird's nest), and the price is that row's cell. Above the last step: the per-kg row that
//    covers the weight × whole kilos (rounded up). Weights between the last step and the first per-kg row (the
//    sheets jump from 20 kg to "21+") take the per-kg row.
//  - Per-kg tables (brackets: Japan/Korea/Taiwan, sea Australia, ...): the bracket that holds the whole kilos ×
//    whole kilos. Below the first bracket: no price (the sheet gives none).
//  - ASSUMPTION: a shipment of several parcels is priced on the sum of their weights (one consignment).
//  - A per-kg cell below 10.000 ₫ is read as thousands (UK "21+" says 180/220/240 where other sheets write
//    180.000): flagged as needing Ellie's confirmation.
//  - Prices are without VAT where the sheet says so (meta.vat), and without surcharges (security/customs list).

export type ParcelDims = { kg: number; l?: number; w?: number; h?: number };
export type EllieCost = {
  table: string; tableTitle: string; column: string; columnLabel: string;
  billableKg: number; row: string; vnd: number;
  notes: string[]; warnings: string[];
};

const EPS = 1e-9;
const parcelKg = (p: ParcelDims, divisor: number) => {
  const vol = p.l && p.w && p.h && divisor > 0 ? (p.l * p.w * p.h) / divisor : 0;
  return Math.max(Number(p.kg) || 0, vol);
};

export async function ellieCost(q: Queryable, actor: Actor, input: { table: string; column?: string; postcode?: string; parcels: ParcelDims[] }): Promise<EllieCost> {
  const { listId, table: t } = await activePriceTable(q, actor, input.table);
  if (!listId) throw new ServiceError("Chưa có bảng giá vốn đang dùng. Chủ hệ thống nhập bảng giá trước.", "not_found");
  if (!t) throw new ServiceError(`Bảng giá không có dịch vụ ${input.table}.`, "not_found");
  if (t.currency !== "VND") throw new ServiceError(`Bảng ${t.title} tính bằng ${t.currency}: chưa hỗ trợ (cần tỷ giá).`);
  if (!["steps", "brackets"].includes(t.kind) || t.rows.some((r) => r.kind === "zone")) throw new ServiceError(`Bảng ${t.title} (giá theo zone đường biển) chưa được bộ tính hỗ trợ.`);
  if (!input.parcels.length) throw new ServiceError("Cần ít nhất một kiện.");

  const notes: string[] = [], warnings: string[] = [];
  const meta = t.meta ?? {};
  const divisor = Number(meta.divisor) || 0;
  if (!divisor) notes.push("Bảng không ghi hệ số quy đổi thể tích: chỉ tính cân thực.");

  // Column: given, or from the postcode's zone on sheets that have a zone list (Australia).
  let column = input.column ?? "";
  if (!column && input.postcode && typeof meta.zoneScheme === "string") {
    const z = await lookupZone(q, actor, listId, meta.zoneScheme, input.postcode);
    if (!z) throw new ServiceError(`Mã bưu chính ${input.postcode} không có trong bảng zone.`);
    if (/check/i.test(z.zone)) throw new ServiceError(`Mã ${input.postcode}: bảng ghi "${z.zone}", cần tra theo tên vùng (suburb).`);
    const col = t.columns.find((c) => c.label.trim().toUpperCase() === z.zone.trim().toUpperCase());
    if (!col) throw new ServiceError(`Zone "${z.zone}" của mã ${input.postcode} không khớp cột giá nào của bảng ${t.title}.`);
    column = col.key;
    notes.push(`Mã ${input.postcode} thuộc zone ${z.zone}.`);
    if ("conflict" in z && z.conflict) warnings.push(`Bảng ghi mã ${input.postcode} hai lần (còn ${z.conflict.join(", ")}): hỏi lại hãng.`);
  }
  const col = t.columns.find((c) => c.key === column);
  if (!col) throw new ServiceError(`Chọn cột giá của bảng ${t.title}: ${t.columns.map((c) => c.label).join("; ")}.`);
  if (/cần xác nhận/i.test(col.label)) warnings.push(`Cột "${col.label}" chưa rõ ứng với dịch vụ nào.`);

  // A column may have its own divisor (US HK column F "Cây Xanh DIM:LxWxH/5000"); else the sheet's.
  const colDivisor = Number((meta.columnDivisor as Record<string, number> | undefined)?.[col.key]) || divisor;
  if (colDivisor !== divisor) notes.push(`Cột ${col.label}: quy đổi thể tích chia ${colDivisor}.`);
  const kgs = input.parcels.map((p) => parcelKg(p, colDivisor));
  const maxParcel = Number(meta.maxParcelKg) || 0;
  if (maxParcel && kgs.some((k) => k > maxParcel + EPS)) warnings.push(`Có kiện nặng hơn ${maxParcel} kg (giới hạn mỗi kiện của tuyến).`);
  if (input.parcels.length > 1) notes.push("Giả định: nhiều kiện tính chung một lô (cộng cân các kiện).");
  const total = kgs.reduce((a, b) => a + b, 0);
  if (total <= 0) throw new ServiceError("Cân nặng phải lớn hơn 0.");
  if (typeof meta.vat === "string") notes.push(meta.vat);
  if (typeof meta.question === "string") warnings.push(`Bảng giá còn câu hỏi: ${meta.question}`);

  const amount = (row: string) => t.grid[row]?.[column]?.amount ?? null;
  const perKgCell = (row: string) => {
    const a = amount(row);
    if (a === null) return null;
    if (a < 10_000) { warnings.push(`Ô giá/kg dòng ${row} ghi ${a} (các bảng khác ghi đủ đồng): tạm hiểu là ${(a * 1000).toLocaleString("vi-VN")} ₫/kg, cần hãng xác nhận.`); return a * 1000; }
    return a;
  };
  const whole = Math.ceil(total - EPS);

  if (t.kind === "steps") {
    const steps = t.rows.filter((r) => r.kind === "step" && r.toKg !== null && amount(r.key) !== null).sort((a, b) => (a.toKg as number) - (b.toKg as number));
    const step = steps.find((s) => total <= (s.toKg as number) + EPS);
    if (step) return done(step.toKg as number, step.key, Math.round(amount(step.key)!)); // the figure Excel shows (#,##0)
    const per = t.rows.filter((r) => r.kind === "per_kg").find((r) => whole >= (r.fromKg ?? 0) && (r.toKg === null || whole < r.toKg));
    if (!per) throw new ServiceError(`${whole} kg vượt bảng ${t.title}.`);
    const rate = perKgCell(per.key);
    if (rate === null) throw new ServiceError(`Bảng không có giá dòng ${per.key} cột ${col.label}.`);
    if (steps.length && total > (steps.at(-1)!.toKg as number) && whole < (per.fromKg ?? whole)) notes.push(`Cân nằm giữa bậc cuối và dòng ${per.key}: tính theo dòng ${per.key}.`);
    return done(whole, per.key, Math.ceil(rate * whole - EPS));
  }
  // brackets: price per kg × whole kilos
  const br = t.rows.find((r) => r.kind === "bracket" && whole >= (r.fromKg ?? 0) && (r.toKg === null || whole <= r.toKg));
  if (!br) throw new ServiceError(`Bảng ${t.title} không có giá cho ${whole} kg (bậc thấp nhất từ ${Math.min(...t.rows.map((r) => r.fromKg ?? Infinity))} kg).`);
  const rate = perKgCell(br.key);
  if (rate === null) throw new ServiceError(`Bảng không có giá dòng ${br.key} cột ${col.label}.`);
  return done(whole, br.key, Math.ceil(rate * whole - EPS));

  function done(billableKg: number, row: string, vnd: number): EllieCost {
    return { table: t!.code, tableTitle: t!.title, column, columnLabel: col!.label, billableKg, row, vnd, notes, warnings };
  }
}

// Which Ellie service and column fit an international order (country, postcode), as far as the sheet tells.
// Returns null when the sheet has no service for the country. US/Canada/NZ columns depend on the state/area,
// which the order may not hold: the first candidate is used and the others are listed.
const EU_COLS: Record<string, string> = {
  DE: "de", BE: "be_fr_nl_at_dk", FR: "be_fr_nl_at_dk", NL: "be_fr_nl_at_dk", AT: "be_fr_nl_at_dk", DK: "be_fr_nl_at_dk",
  IT: "it_pl_es_pt_ie_cz_lu", PL: "it_pl_es_pt_ie_cz_lu", ES: "it_pl_es_pt_ie_cz_lu", PT: "it_pl_es_pt_ie_cz_lu", IE: "it_pl_es_pt_ie_cz_lu", CZ: "it_pl_es_pt_ie_cz_lu", LU: "it_pl_es_pt_ie_cz_lu",
  EE: "ee_lt_lv_fi_bg", LT: "ee_lt_lv_fi_bg", LV: "ee_lt_lv_fi_bg", FI: "ee_lt_lv_fi_bg", BG: "ee_lt_lv_fi_bg", RO: "ro_hu", HU: "ro_hu",
  CH: "ch_no_se", NO: "ch_no_se", SE: "ch_no_se",
};
export function serviceFor(country: string, postcode = ""): { table: string; column?: string; postcode?: string; note?: string } | null {
  const c = country.toUpperCase();
  const zip = postcode.replace(/\D/g, "");
  if (c === "GB" || c === "UK") return { table: "uk_air", column: "thuong" };
  if (c === "AU") return postcode ? { table: "au_air", postcode } : { table: "au_air", column: "metro_2", note: "Chưa có mã bưu chính: tạm tính zone METRO 2." };
  if (c === "US") {
    const ca = zip.length >= 3 && Number(zip.slice(0, 3)) >= 900 && Number(zip.slice(0, 3)) <= 961;
    return { table: "us_air", column: ca ? "ust_ca" : "ust_rest", note: zip ? (ca ? "ZIP thuộc California." : "ZIP ngoài California.") : "Chưa có ZIP: tạm tính bang ngoài California." };
  }
  if (c === "CA") return { table: "ca_air", column: "east", note: "Chưa biết bang: tạm tính nhóm bang miền Đông (ON, QC, ...)." };
  if (c === "NZ") return { table: "nz_air", column: "akl", note: "Zone NZ chưa ghép được với cột giá: tạm tính AKL." };
  if (c === "JP") return { table: "jp_kr_tw", column: "jp" };
  if (c === "KR") return { table: "jp_kr_tw", column: "kr" };
  if (c === "TW") return { table: "jp_kr_tw", column: "tw" };
  if (EU_COLS[c]) return { table: "eu_air", column: EU_COLS[c] };
  return null;
}

// The Ellie cost for an international order, for the quote card. Weight: the warehouse's when checked, else the
// customer's (no dimensions at order level, so no volumetric weight). Never throws: returns the reason instead.
// Non-owners do not see the postcode itself (customer details are owner-only), only the zone it gives.
export async function ellieCostForOrder(q: Queryable, actor: Actor, code: string): Promise<{ cost: EllieCost | null; reason: string | null; note: string | null }> {
  const a = staff(actor, ["admin", "manager", "staff"]);
  const o = await loadOrder(q, a, code);
  if (!staffSeesRow(a, o)) throw NOT_FOUND();
  const svc = o.dest_country ? serviceFor(String(o.dest_country), String(o.receiver_postcode ?? "")) : null;
  const kg = o.checked_weight_kg !== null ? n(o.checked_weight_kg) : n(o.declared_weight_kg);
  const hide = (s: string) => (isOwner(a) || !svc?.postcode ? s : s.split(svc.postcode).join("(ẩn)"));
  const price = async () => {
    try {
      const c = await ellieCost(q, a, { table: svc!.table, column: svc!.column, postcode: svc!.postcode, parcels: [{ kg }] });
      return { cost: { ...c, notes: c.notes.map(hide), warnings: c.warnings.map(hide) }, reason: null, note: svc!.note ?? (o.checked_weight_kg !== null ? "Theo cân kho." : "Theo cân khách khai, chưa có cân kho.") };
    } catch (err) {
      if (err instanceof ServiceError) return { cost: null, reason: hide(err.message), note: svc!.note ?? null };
      throw err;
    }
  };
  // Unit 04: the route check and the price lookup run together (one round trip less on the order page).
  const [routes, priced] = await Promise.all([allRoutes(q), svc && kg > 0 ? price() : null]);
  const intl = routes.find((r) => r.id === n(o.route_id))?.international === true;
  if (!intl || !o.dest_country) return { cost: null, reason: null, note: null };
  if (!svc) return { cost: null, reason: `Bảng giá vốn không có tuyến bay thẳng tới ${String(o.dest_country)}.`, note: null };
  if (!(kg > 0)) return { cost: null, reason: "Chưa có cân nặng.", note: null };
  return priced!;
}
