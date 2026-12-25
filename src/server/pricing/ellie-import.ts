import type ExcelJS from "exceljs";

// Plan 10 P1: read Ellie Logistics' agency price list (xlsx, 23 hand-made sheets) into structured data.
// Rules: numbers are kept exactly as stored in Excel (no rounding here); every table checks its header cells
// first and stops with "sheet!cell" when the layout moved, instead of guessing. Each value keeps its source cell.

export class PriceImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceImportError";
  }
}

export type PriceColumn = { key: string; label: string };
export type PriceRow = { key: string; label: string; fromKg: number | null; toKg: number | null; kind: "step" | "per_kg" | "bracket" | "zone" };
export type PriceCell = { row: string; col: string; amount: number | null; raw: string; src: string };
export type PriceTable = {
  code: string; sheet: string; title: string;
  kind: "steps" | "brackets" | "delivery_fee";
  currency: "VND" | "USD" | "EUR";
  columns: PriceColumn[]; rows: PriceRow[]; cells: PriceCell[];
  meta: Record<string, unknown>;
};
export type PriceZone = { scheme: string; key: string; zone: string; extra: Record<string, unknown>; src: string };
export type PriceSurcharge = { group: string; label: string; raw: string; low: number | null; high: number | null; unit: string | null; caseByCase: boolean; notAccepted: boolean; src: string };
export type PriceNote = { sheet: string; src: string; text: string };
export type ParsedPriceList = { sheets: string[]; tables: PriceTable[]; zones: PriceZone[]; surcharges: PriceSurcharge[]; notes: PriceNote[] };

/* ------------------------------------------------------------------ cells */

type Ctx = { wb: ExcelJS.Workbook; used: Map<string, Set<string>> };

function sheetOf(ctx: Ctx, name: string): ExcelJS.Worksheet {
  const ws = ctx.wb.worksheets.find((w) => w.name.trim() === name);
  if (!ws) throw new PriceImportError(`Thiếu sheet "${name}".`);
  return ws;
}

function rawValue(c: ExcelJS.Cell): unknown {
  const v = c.value as unknown;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if ("result" in o) return o.result;
    if ("richText" in o) return (o.richText as { text: string }[]).map((t) => t.text).join("");
    if ("text" in o) return o.text;
    if ("error" in o) return null;
  }
  return v;
}

function cellAt(ws: ExcelJS.Worksheet, addr: string) {
  const c = ws.getCell(addr);
  return c.isMerged && c.master.address !== c.address ? c.master : c;
}

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const textOf = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v));

function markUsed(ctx: Ctx, ws: ExcelJS.Worksheet, addr: string) {
  const set = ctx.used.get(ws.name) ?? new Set<string>();
  set.add(cellAt(ws, addr).address);
  ctx.used.set(ws.name, set);
}

function text(ctx: Ctx, ws: ExcelJS.Worksheet, addr: string): string {
  markUsed(ctx, ws, addr);
  return textOf(rawValue(cellAt(ws, addr))).normalize("NFC").trim();
}

function expectText(ctx: Ctx, ws: ExcelJS.Worksheet, addr: string, contains: string) {
  const t = text(ctx, ws, addr);
  if (!norm(t).includes(norm(contains))) {
    throw new PriceImportError(`${ws.name.trim()}!${addr}: cần có "${contains}", trong file là "${t.slice(0, 80)}". Bố cục sheet đã đổi.`);
  }
}

/** A price value: a number, or text such as "165.000đ/kg", "3,7", "260 $". "Check" and empty → null. */
export function parseMoney(raw: string): number | null {
  const s = raw.replace(/\s+/g, "").toLowerCase();
  if (!s || /check|case/.test(s)) return null;
  const m = s.match(/^([0-9][0-9.,]*)/);
  if (!m) return null;
  let n = m[1];
  if (/^\d{1,3}([.,]\d{3})+$/.test(n)) n = n.replace(/[.,]/g, ""); // 165.000 / 26,500
  else n = n.replace(",", ".");
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

function money(ctx: Ctx, ws: ExcelJS.Worksheet, addr: string): { amount: number | null; raw: string } | null {
  markUsed(ctx, ws, addr);
  const v = rawValue(cellAt(ws, addr));
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return { amount: v, raw: String(v) };
  const raw = textOf(v).trim();
  if (!raw) return null;
  return { amount: parseMoney(raw), raw };
}

// A weight written in a label: "0,5" and "2.5" are decimals; "1,000" / "1.000" (a non-zero whole part, groups of
// exactly three digits) is a thousand. Audit 21/11/2026: "1,000+ kg" was read as 1 kg.
const KG_NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?![\d])|\d+(?:[.,]\d+)?`;
function kgNumber(s: string): number {
  return /^[1-9]\d{0,2}([.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, "")) : Number(s.replace(",", "."));
}

function weightOf(ctx: Ctx, ws: ExcelJS.Worksheet, addr: string): { label: string; from: number | null; to: number | null } {
  markUsed(ctx, ws, addr);
  const v = rawValue(cellAt(ws, addr));
  if (typeof v === "number") return { label: String(v), from: v, to: v };
  const t = textOf(v).trim();
  const range = t.replace(/\s/g, "").match(new RegExp(`^(${KG_NUM})\\.?[-–—]+(${KG_NUM})`));
  if (range) return { label: t, from: kgNumber(range[1]), to: kgNumber(range[2]) };
  const plus = t.match(new RegExp(`(${KG_NUM})`));
  if (plus) return { label: t, from: kgNumber(plus[1]), to: null };
  throw new PriceImportError(`${ws.name.trim()}!${addr}: không đọc được mức cân "${t}".`);
}

const colLetter = (n: number) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const colNumber = (l: string) => l.split("").reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0);

/* ------------------------------------------------------- step tables (A) */

type StepSpec = {
  code: string; sheet: string; title: string;
  header: [string, string][];
  rows: [number, number];
  cols: [string, string, string][]; // letter, key, label
  perKg?: number[]; // rows priced per kg above the last step; each runs until the next one starts
  meta: Record<string, unknown>;
};

function stepTable(ctx: Ctx, s: StepSpec): PriceTable {
  const ws = sheetOf(ctx, s.sheet);
  for (const [addr, t] of s.header) expectText(ctx, ws, addr, t);
  const rows: PriceRow[] = [];
  const cells: PriceCell[] = [];
  let prev = -1;
  for (let r = s.rows[0]; r <= s.rows[1]; r++) {
    const w = weightOf(ctx, ws, `A${r}`);
    if (w.from === null) throw new PriceImportError(`${s.sheet}!A${r}: thiếu mức cân.`);
    // A range row ("0-3") may end where the previous step ended: the US sheet lists 0.5…3 for one line, then "0-3" for the others.
    const isRange = w.to !== null && w.to !== w.from;
    if (isRange ? (w.to as number) < prev : (w.to ?? w.from) <= prev) throw new PriceImportError(`${s.sheet}!A${r}: mức cân ${w.label} không tăng dần.`);
    prev = w.to ?? w.from;
    const key = w.from === w.to ? String(w.from) : `${w.from}-${w.to}`;
    rows.push({ key, label: w.label, fromKg: w.from === w.to ? null : w.from, toKg: w.to, kind: "step" });
    for (const [letter, col] of s.cols) {
      const m = money(ctx, ws, `${letter}${r}`);
      if (m) cells.push({ row: key, col, amount: m.amount, raw: m.raw, src: `${s.sheet}!${letter}${r}` });
    }
  }
  const perKg = s.perKg ?? [];
  const froms = perKg.map((r) => weightOf(ctx, ws, `A${r}`));
  for (let i = 0; i < perKg.length; i++) {
    const r = perKg[i], w = froms[i];
    const key = `${w.from}+`;
    const next = froms[i + 1]?.from ?? null;
    rows.push({ key, label: w.label, fromKg: w.from, toKg: next, kind: "per_kg" });
    for (const [letter, col] of s.cols) {
      const m = money(ctx, ws, `${letter}${r}`);
      if (m) cells.push({ row: key, col, amount: m.amount, raw: m.raw, src: `${s.sheet}!${letter}${r}` });
    }
  }
  return { code: s.code, sheet: s.sheet, title: s.title, kind: "steps", currency: "VND", columns: s.cols.map(([, key, label]) => ({ key, label })), rows, cells, meta: s.meta };
}

/* ---------------------------------------------- bracket / zone grids (B) */

type GridSpec = {
  code: string; sheet: string; title: string; kind: PriceTable["kind"]; currency: PriceTable["currency"];
  header: [string, string][];
  rowLabelCol: string; rows: number[]; rowKind: PriceRow["kind"];
  cols: [string, string, string][];
  meta: Record<string, unknown>;
};

function gridTable(ctx: Ctx, s: GridSpec): PriceTable {
  const ws = sheetOf(ctx, s.sheet);
  for (const [addr, t] of s.header) expectText(ctx, ws, addr, t);
  const rows: PriceRow[] = [];
  const cells: PriceCell[] = [];
  for (const r of s.rows) {
    const label = text(ctx, ws, `${s.rowLabelCol}${r}`);
    if (!label) throw new PriceImportError(`${s.sheet}!${s.rowLabelCol}${r}: thiếu nhãn dòng.`);
    let from: number | null = null, to: number | null = null;
    if (s.rowKind === "bracket") {
      const w = weightOf(ctx, ws, `${s.rowLabelCol}${r}`);
      from = w.from; to = w.to === w.from ? null : w.to;
    }
    const key = s.rowKind === "zone" ? label.replace(/\s+/g, " ").toUpperCase() : `${from}${to !== null ? `-${to}` : "+"}`;
    rows.push({ key, label, fromKg: from, toKg: to, kind: s.rowKind });
    for (const [letter, col] of s.cols) {
      const m = money(ctx, ws, `${letter}${r}`);
      if (m) cells.push({ row: key, col, amount: m.amount, raw: m.raw, src: `${s.sheet}!${letter}${r}` });
    }
  }
  return { code: s.code, sheet: s.sheet, title: s.title, kind: s.kind, currency: s.currency, columns: s.cols.map(([, key, label]) => ({ key, label })), rows, cells, meta: s.meta };
}

/* ------------------------------------------------------------------ specs */

const VAT = "Giá chưa gồm VAT 8%";
const ASK = (n: number) => `Câu hỏi ${n} trong kế hoạch 10, mục 4`;

const STEP_SPECS: StepSpec[] = [
  {
    code: "uk_air", sheet: "BAY THẲNG UK VÀ ĐÔNG LẠNH", title: "UK bay thẳng từ HCM (bao thuế, bao thủ tục)",
    header: [["A2", "UK BAY THẲNG"], ["A3", "Weight"], ["B3", "HÀNG THÔNG THƯỜNG"], ["C3", "ĐÔNG LẠNH KHÔNG BẢO HIỂM"], ["D3", "HOÀN CƯỚC 100%"], ["A44", "From 21 kgs"]],
    rows: [4, 43], perKg: [45, 46],
    cols: [["B", "thuong", "Hàng thông thường"], ["C", "dong_lanh", "Đông lạnh không bảo hiểm"], ["D", "dong_lanh_bh", "Đông lạnh hoàn cước 100%"]],
    meta: { country: "GB", mode: "air", transit: "6-12 ngày", divisor: 6000, vat: VAT, packingFrozenVnd: 250000, question: `Giá/kg từ 21 kg ghi 180/220/240 (các sheet khác ghi đủ đồng). ${ASK(1)}` },
  },
  {
    code: "eu_air", sheet: "BAY NHANH CHÂU ÂU", title: "Bay nhanh châu Âu",
    header: [["A2", "Weight"], ["B2", "DPD"], ["G2", "DHL"], ["B3", "Germany"], ["C3", "Belgium"], ["D3", "Italy"], ["E3", "Estonia"], ["F3", "Romania"], ["G3", "Switzerland"]],
    rows: [4, 43], perKg: [44, 45],
    cols: [
      ["B", "de", "Đức (DPD, bao thuế)"], ["C", "be_fr_nl_at_dk", "Bỉ, Pháp, Hà Lan, Áo, Đan Mạch (DPD, bao thuế)"],
      ["D", "it_pl_es_pt_ie_cz_lu", "Ý, Ba Lan, Tây Ban Nha, Bồ Đào Nha, Ireland, Séc, Luxembourg (DPD, bao thuế)"],
      ["E", "ee_lt_lv_fi_bg", "Estonia, Litva, Latvia, Phần Lan, Bulgaria (DPD, bao thuế)"], ["F", "ro_hu", "Romania, Hungary (DPD, bao thuế)"],
      ["G", "ch_no_se", "Thụy Sĩ, Na Uy, Thụy Điển (DHL, không bao thuế)"],
    ],
    meta: { region: "EU", mode: "air", transit: "7-14 ngày", divisor: 5000, vat: VAT, question: `Cột nào DPD, cột nào DHL. ${ASK(9)}` },
  },
  {
    code: "au_air", sheet: "BAY THẲNG ÚC VÀ ĐÔNG LẠNH", title: "Bay thẳng Úc (và đông lạnh MEL)",
    header: [["A2", "ĐÔNG LẠNH"], ["D2", "BAY THẲNG VN -MEL"], ["A3", "Weight"], ["B3", "GIÁ CƯỚC"], ["C3", "BẢO HIỂM HOÀN CƯỚC"], ["D3", "METRO 1"], ["E3", "METRO 2"], ["F3", "OTHER"], ["G3", "REMOTE"], ["A44", "21+"]],
    rows: [4, 43], perKg: [45],
    cols: [
      ["B", "dong_lanh", "Đông lạnh (chỉ bang MEL)"], ["C", "dong_lanh_bh", "Đông lạnh bảo hiểm hoàn cước"],
      ["D", "metro_1", "METRO 1"], ["E", "metro_2", "METRO 2"], ["F", "other", "OTHER"], ["G", "remote", "REMOTE"],
    ],
    meta: { country: "AU", mode: "air", divisor: 6000, vat: VAT, maxParcelKg: 22, zoneScheme: "au_air", note: "Đơn từ 2 thùng: mỗi thùng trên 10 kg, dưới thì tính giá lẻ dưới 10 kg" },
  },
  {
    code: "us_air", sheet: "CHUYÊN TUYẾN MỸ", title: "Chuyên tuyến Mỹ bay thẳng, bao thuế nhập khẩu",
    header: [["A2", "BAY THẲNG USA"], ["A3", "LINE"], ["B3", "UST"], ["D3", "USK"], ["F3", "USBH"], ["B4", "CALIFORNIA"], ["C4", "PHẦN CÒN LẠI"], ["D4", "CALIFORNIA"], ["E4", "PHẦN CÒN LẠI"], ["F4", "CALIFORNIA"], ["G4", "PHẦN CÒN LẠI"]],
    rows: [5, 46], perKg: [47],
    cols: [
      ["B", "ust_ca", "UST hàng thường · California"], ["C", "ust_rest", "UST hàng thường · bang khác"],
      ["D", "usk_ca", "USK hàng lộn xộn · California"], ["E", "usk_rest", "USK hàng lộn xộn · bang khác"],
      ["F", "usbh_ca", "USBH hoàn 100% cước · California"], ["G", "usbh_rest", "USBH hoàn 100% cước · bang khác"],
    ],
    meta: { country: "US", mode: "air", transit: "8-12 ngày", divisor: 6000, vat: VAT, maxParcelKg: 21.8, remoteFeeVnd: 500000, question: "Dòng '0-3' có giá USK (D11, E11) lớn hơn dòng 3 kg; cột USK có vẻ lệch 1 dòng. Cần xác nhận." },
  },
  {
    code: "us_hk", sheet: "CHUYÊN TUYẾN US HK", title: "Chuyên tuyến Mỹ hàng khó (USHK, FK, FK-BH, cây xanh)",
    header: [["A2", "ELLIE-USHK"], ["A3", "WEIGHT"], ["B3", "CALIFORNIA"], ["C3", "PHẦN CÒN LẠI"]],
    rows: [4, 39], perKg: [40, 41, 42],
    cols: [
      ["B", "ushk_ca", "USHK · California"], ["C", "ushk_rest", "USHK · bang khác"],
      ["D", "col_d", "Cột D (cần xác nhận: FK?)"], ["E", "col_e", "Cột E (cần xác nhận: FK-BH?)"], ["F", "col_f", "Cột F (cần xác nhận: cây xanh?)"],
    ],
    meta: { country: "US", mode: "air", divisor: 6000, columnDivisor: { col_f: 5000 }, vat: VAT, question: `5 cột giá ứng với dịch vụ nào. ${ASK(5)}` },
  },
  {
    code: "dhl_5000", sheet: "DHL - VN 5000", title: "DHL VN 5000 (Mỹ, Canada)",
    header: [["A2", "TRỌNG LƯỢNG"], ["B2", "USA"], ["C2", "CANADA"]],
    rows: [3, 45], perKg: [46],
    cols: [["B", "us", "Mỹ"], ["C", "ca", "Canada"]],
    meta: { mode: "express", divisor: 5000, vat: "Chưa VAT 8%; không lấy hóa đơn không cộng VAT", payment: "Thanh toán trong ngày, không công nợ" },
  },
  {
    code: "ca_air", sheet: "CT CANADA", title: "Chuyên tuyến Canada bao thuế",
    header: [["A2", "Khối lượng"], ["B2", "CANADA"], ["B3", "BC, AB"], ["C3", "ON, QC"]],
    rows: [5, 44], perKg: [45, 46],
    cols: [["B", "west", "Bang BC, AB, SK, NT, YT"], ["C", "east", "Bang ON, QC, MB, NS, NB, NL"]],
    meta: { country: "CA", mode: "air", divisor: 6000, vat: VAT },
  },
  {
    code: "nz_air", sheet: "CT NZ", title: "Chuyên tuyến New Zealand",
    header: [["A1", "KG"], ["B1", "AKL"], ["C1", "WLG"], ["D1", "NIO"], ["A42", "21kg"]],
    rows: [2, 41], perKg: [43, 44],
    cols: [["B", "akl", "AKL"], ["C", "wlg_chc", "WLG + CHC"], ["D", "nio_sio", "NIO + SIO"]],
    meta: { country: "NZ", mode: "air", vat: VAT, maxParcelKg: 20, zoneScheme: "nz", question: `Zone 1-5 ứng với cột nào. ${ASK(6)}` },
  },
  {
    code: "yen_bh", sheet: "YEN SAO BAO HIEM", title: "Yến bảo hiểm (Úc, EU, Canada, UK)",
    header: [["A3", "Weight"], ["B3", "YENBH"], ["A5", "CHANNEL ID"]],
    rows: [6, 25],
    cols: [["B", "yenbh", "YENBH"]],
    meta: { mode: "air", divisor: 6000, compensation: "Tối đa 2.500.000 ₫/100 g, không đền cước", prepaid: true },
  },
  {
    code: "jewelry", sheet: "HÀNG TRANG SỨC GIÁ TRỊ CAO", title: "Hàng trang sức giá trị cao (1 kg)",
    header: [["A2", "KGS"], ["B2", "PHILIPIN"], ["C2", "JAPAN"], ["D2", "USA"], ["E2", "CANADA"], ["F2", "EU"]],
    rows: [3, 3],
    cols: [["B", "ph_my", "Philippines, Malaysia"], ["C", "jp_kr", "Nhật, Hàn"], ["D", "us_au_nz", "Mỹ, Úc, New Zealand"], ["E", "ca_mx", "Canada, Mexico"], ["F", "eu", "EU"]],
    meta: { mode: "air", insurance: "20% giá trị kê khai, đền 100% giá trị", securityFeeVnd: 500000, perItemVnd: 100000, note: "Chưa gồm thuế nhập khẩu" },
  },
];

const GRID_SPECS: GridSpec[] = [
  {
    code: "jp_kr_tw", sheet: "BẢNG GIÁ JAPAN - HÀN - ĐÀI", title: "Nhật, Hàn, Đài Loan (giá/kg)", kind: "brackets", currency: "VND",
    header: [["A1", "Weight"], ["B1", "JAPAN"], ["C1", "HÀN QUỐC"], ["D1", "ĐÀI LOAN"]],
    rowLabelCol: "A", rows: [2, 3], rowKind: "bracket",
    cols: [["B", "jp", "Nhật (làm tròn 1 kg)"], ["C", "kr", "Hàn (bay Đà Nẵng; HN +5k/kg, HCM +11k/kg)"], ["D", "tw", "Đài Loan"]],
    meta: { mode: "air", unit: "per_kg", maxParcelKg: 30, note: "Đã gồm ship nội địa; chưa VAT" },
  },
  {
    code: "au_sea", sheet: "SEA HCM-AUSTRALIA", title: "Đường biển HCM - Úc (giá/kg)", kind: "brackets", currency: "VND",
    header: [["A4", "WEIGHT"], ["C9", "METRO"], ["G9", "REMOT"], ["K9", "METRO"], ["O9", "REMOTE"], ["A10", "SERVICES"]],
    rowLabelCol: "A", rows: [11, 12, 13, 14, 15, 16], rowKind: "bracket",
    cols: [["C", "toll_metro", "Toll/AusPost · METRO"], ["G", "toll_remote", "Toll/AusPost · REMOTE"], ["K", "truck_metro", "Trucking · METRO"], ["O", "truck_remote", "Trucking · REMOTE"]],
    meta: { country: "AU", mode: "sea", unit: "per_kg", divisor: 4000, fx: { AUD: 19000 }, zoneScheme: "au_sea", note: "Dưới 21 kg đi AusPost" },
  },
  {
    code: "us_sea_truck_kg", sheet: "SEA US TRUCKING HÀNG TP,MP,HK", title: "Đường biển Mỹ trucking: giá/kg", kind: "brackets", currency: "VND",
    header: [["A1", "USA TRUCKING"], ["B2", "Đơn giá VND / Kg"], ["B3", "21KG-99KG"], ["C3", "100KG-299KG"], ["D3", "300KG-499KG"], ["E3", "500KG++"]],
    rowLabelCol: "A", rows: [4], rowKind: "zone",
    cols: [["B", "21-99", "21-99 kg"], ["C", "100-299", "100-299 kg"], ["D", "300-499", "300-499 kg"], ["E", "500+", "500 kg trở lên"]],
    meta: { country: "US", mode: "sea", unit: "per_kg", divisor: 6000, note: "Ô giá gộp cho mọi zone (ô B4:B11 gộp)", fx: { USD: 26500 } },
  },
  {
    code: "us_sea_truck_delivery", sheet: "SEA US TRUCKING HÀNG TP,MP,HK", title: "Đường biển Mỹ trucking: phí giao (USD/đơn)", kind: "delivery_fee", currency: "USD",
    header: [["F2", "Phí giao hàng tính bằng USD"], ["F3", "Dưới 250KG"], ["M3", "1751KG"]],
    rowLabelCol: "A", rows: [4, 5, 6, 7, 8, 9, 10, 11], rowKind: "zone",
    cols: [["F", "lt250", "Dưới 250 kg"], ["G", "lt500", "Dưới 500 kg"], ["H", "lt750", "Dưới 750 kg"], ["I", "lt1000", "Dưới 1000 kg"], ["J", "lt1250", "Dưới 1250 kg"], ["K", "lt1500", "Dưới 1500 kg"], ["L", "lt1750", "Dưới 1750 kg"], ["M", "ge1751", "Từ 1751 kg"]],
    meta: { country: "US", fx: { USD: 26500 }, zoneScheme: "us_zip3" },
  },
  {
    code: "us_sea_ups_tpmp", sheet: "SEA USA -UPS HANG TP,MP,HK", title: "Đường biển Mỹ giao UPS: thực phẩm, mỹ phẩm (giá/kg)", kind: "brackets", currency: "VND",
    header: [["B3", "thực phẩm, mỹ phẩm"], ["B4", "500KG+"], ["C4", "100KG-499KG"], ["D4", "50KG-99KG"], ["E4", "21KG-49KG"], ["F4", "12KG-20KG"]],
    rowLabelCol: "A", rows: [5, 6, 7, 8, 9, 10, 11], rowKind: "zone",
    cols: [["B", "500+", "500 kg trở lên"], ["C", "100-499", "100-499 kg"], ["D", "50-99", "50-99 kg"], ["E", "21-49", "21-49 kg"], ["F", "12-20", "12-20 kg"]],
    meta: { country: "US", mode: "sea", unit: "per_kg", divisor: 6000, zoneScheme: "us_zip3", insurance: "2 lần cước, hoàn 100% cước nếu không thông quan" },
  },
  {
    code: "us_sea_ups_thuong", sheet: "SEA USA -UPS HANG TP,MP,HK", title: "Đường biển Mỹ giao UPS: hàng thường (giá/kg)", kind: "brackets", currency: "VND",
    header: [["I2", "hàng thường"], ["I3", "500KG+"], ["J3", "100KG-499KG"], ["K3", "50KG-99KG"], ["L3", "21KG-49KG"], ["M3", "12KG-20KG"]],
    rowLabelCol: "H", rows: [4, 5, 6, 7, 8, 9, 10, 11], rowKind: "zone",
    cols: [["I", "500+", "500 kg trở lên"], ["J", "100-499", "100-499 kg"], ["K", "50-99", "50-99 kg"], ["L", "21-49", "21-49 kg"], ["M", "12-20", "12-20 kg"]],
    meta: { country: "US", mode: "sea", unit: "per_kg", divisor: 6000, zoneScheme: "us_zip3", promo: "Trên 500 kg giảm 1.000 ₫/kg (chỉ hàng thường)" },
  },
  {
    code: "eu_sea", sheet: "SEA HCM-EU", title: "Đường biển HCM - châu Âu (EUR/kg)", kind: "brackets", currency: "EUR",
    header: [["A2", "MỨC CÂN"], ["B2", "EURO"], ["C2", "PHÍ SHIP NỘI ĐỊA EU"]],
    rowLabelCol: "A", rows: [3, 4, 5, 6, 7], rowKind: "bracket",
    cols: [["B", "eur_kg", "EUR/kg"]],
    meta: { region: "EU", mode: "sea", unit: "per_kg", divisor: 5000, transit: "80-90 ngày", question: `Tỷ giá EUR. ${ASK(10)}` },
  },
];

/* ------------------------------------------------------------------ zones */

const pad = (v: unknown, n: number) => textOf(v).trim().padStart(n, "0");

function zoneRows(ctx: Ctx, sheet: string, header: [string, string][], firstRow: number, fn: (ws: ExcelJS.Worksheet, r: number) => PriceZone | null | "stop") {
  const ws = sheetOf(ctx, sheet);
  for (const [addr, t] of header) expectText(ctx, ws, addr, t);
  const out: PriceZone[] = [];
  for (let r = firstRow; r <= ws.rowCount; r++) {
    const z = fn(ws, r);
    if (z === "stop") break;
    if (z) out.push(z);
  }
  return out;
}

function zones(ctx: Ctx): PriceZone[] {
  const v = (ws: ExcelJS.Worksheet, addr: string) => { markUsed(ctx, ws, addr); return rawValue(cellAt(ws, addr)); };
  const S = (ws: ExcelJS.Worksheet, a: string) => `${ws.name.trim()}!${a}`;
  const auAir = zoneRows(ctx, "ZONE ÚC AIR", [["A2", "POST CODE"], ["B2", "ZONE"]], 3, (ws, r) => {
    const pc = v(ws, `A${r}`), z = v(ws, `B${r}`);
    if (pc === null || pc === undefined || pc === "") return null;
    return { scheme: "au_air", key: pad(pc, 4), zone: textOf(z).replace(/\s+/g, " ").trim(), extra: {}, src: S(ws, `A${r}`) };
  });
  const auSuburb = zoneRows(ctx, "ZONE ÚC AIR", [["D2", "Town"], ["E2", "Postcode"], ["F2", "State"], ["H2", "ZONE"]], 3, (ws, r) => {
    const town = v(ws, `D${r}`), pc = v(ws, `E${r}`);
    if (town === null || town === undefined || town === "") return null;
    return { scheme: "au_air_suburb", key: `${pad(pc, 4)}|${textOf(town).trim().toUpperCase()}`, zone: textOf(v(ws, `H${r}`)).trim(), extra: { state: textOf(v(ws, `F${r}`)).trim(), deed: textOf(v(ws, `G${r}`)).trim() }, src: S(ws, `D${r}`) };
  });
  const auSea = zoneRows(ctx, "ZONE SEA AU", [["A1", "Mã bưu chính"], ["B1", "Zone"], ["C1", "Tier"], ["D1", "Nhóm giá"]], 2, (ws, r) => {
    const pc = v(ws, `A${r}`);
    if (pc === null || pc === undefined || pc === "") return null;
    return { scheme: "au_sea", key: pad(pc, 4), zone: textOf(v(ws, `C${r}`)).trim(), extra: { city: textOf(v(ws, `B${r}`)).trim(), group: textOf(v(ws, `D${r}`)).trim() }, src: S(ws, `A${r}`) };
  });
  const nz = zoneRows(ctx, "ZONE NEW ZEALAND", [["A1", "POSTCODE"], ["B1", "ZONE"]], 2, (ws, r) => {
    const pc = v(ws, `A${r}`);
    if (pc === null || pc === undefined || pc === "") return null;
    return { scheme: "nz", key: pad(pc, 4), zone: textOf(v(ws, `B${r}`)).trim(), extra: {}, src: S(ws, `A${r}`) };
  });
  const usDas = zoneRows(ctx, "VSVX SEA MỸ", [["A9", "Post-code"], ["B9", "Vùng"], ["C9", "Phí VSVX"]], 10, (ws, r) => {
    const pc = v(ws, `A${r}`);
    if (pc === null || pc === undefined || pc === "") return null;
    const fee = v(ws, `C${r}`);
    return { scheme: "us_das", key: pad(pc, 5), zone: textOf(v(ws, `B${r}`)).trim(), extra: { feeVnd: typeof fee === "number" ? fee : parseMoney(textOf(fee)) }, src: S(ws, `A${r}`) };
  });
  const usZip3 = zoneRows(ctx, "ZIP CODE SEA US", [["A15", "First Digit"], ["B15", "3-Digit ZIP"], ["D15", "UPS Ground Zone"]], 16, (ws, r) => {
    const range = textOf(v(ws, `B${r}`)).trim();
    if (!/^\d{3}/.test(range)) return "stop";
    const [from, to] = range.split(/\s*-\s*/);
    return { scheme: "us_zip3", key: from, zone: textOf(v(ws, `D${r}`)).trim(), extra: { from, to: to ?? from, area: textOf(v(ws, `C${r}`)).trim(), transit: textOf(v(ws, `E${r}`)).trim() }, src: S(ws, `B${r}`) };
  });
  return [...auAir, ...auSuburb, ...auSea, ...nz, ...usDas, ...usZip3];
}

/* ------------------------------------------------------------- surcharges */

/** "500,000vND/kiện", "50k/kg", "1tr5-3tr/ máy", "100,000 -200,000VND/kiện", "Check case by case". */
export function parseSurcharge(raw: string): { low: number | null; high: number | null; unit: string | null; caseByCase: boolean; notAccepted: boolean } {
  const s = raw.normalize("NFC");
  const caseByCase = /check|case by case/i.test(s);
  const notAccepted = /không nhận/i.test(s);
  const found: { v: number; bare: boolean; mult: number }[] = [];
  const re = /(\d+(?:[.,]\d{3})*(?:[.,]\d+)?)\s*(tr\d?|triệu|k|nghìn)?/gi;
  // A range may repeat the unit on each side ("500,000 VND/kiện - 1,000,000 VND/kiện"): read the amount before
  // the "/" of every side, not only of the first (audit 21/11/2026: high came out as 500.000 ₫).
  const sides = s.split(/\s+[-–—]\s*|\s*[-–—]\s+/);
  for (const side of sides) {
    const head = side.split("/")[0] ?? side;
    for (const m of head.matchAll(re)) {
      let n = m[1];
      n = /^\d{1,3}([.,]\d{3})+$/.test(n) ? n.replace(/[.,]/g, "") : n.replace(",", ".");
      let v = Number(n);
      const suf = (m[2] ?? "").toLowerCase();
      let mult = 1;
      if (suf.startsWith("tr")) { mult = 1_000_000; v = v * mult + (suf.length > 2 ? Number(suf.slice(2)) * 100_000 : 0); }
      else if (suf === "triệu") { mult = 1_000_000; v *= mult; }
      else if (suf === "k" || suf === "nghìn") { mult = 1000; v *= mult; }
      if (Number.isFinite(v) && v > 0) found.push({ v, bare: !suf, mult });
    }
  }
  // Shorthand range "500-2tr" / "100-200k": the bare small first number is in thousands ("500" = 500.000 ₫ next
  // to "2tr"; "100" = 100.000 ₫ next to "200k").
  if (found.length > 1 && found[0].bare && found[0].v < 1000 && found[1].mult > 1) found[0].v *= 1000;
  const amounts = found.map((f) => f.v);
  const unitMatch = s.match(/\/\s*([^()/,]+?)(?:\s*\(|$|\/|,)/);
  return {
    low: amounts.length ? amounts[0] : null,
    high: amounts.length > 1 ? amounts[1] : amounts.length ? amounts[0] : null,
    unit: unitMatch ? unitMatch[1].trim().toLowerCase() || null : null,
    caseByCase, notAccepted,
  };
}

function surcharges(ctx: Ctx): PriceSurcharge[] {
  const ws = sheetOf(ctx, "PHỤ THU AN NINH & HẢI QUAN");
  const groups: [number, string, string][] = [
    [2, "Hải Quan xuất đầu HCM", "Phụ phí hải quan xuất HCM"],
    [57, "Phụ thu chi An Ninh", "Phụ thu an ninh"],
    [72, "Phụ Thu An Ninh Xuất Từ HN", "Phụ thu an ninh xuất từ HN"],
    [77, "Phụ thu Phí Xuất hàng SEA", "Phụ thu xuất hàng đường biển"],
  ];
  for (const [r, t] of groups) expectText(ctx, ws, `A${r}`, t);
  expectText(ctx, ws, "A97", "GIÁ TRỊ CAO");
  const out: PriceSurcharge[] = [];
  for (let g = 0; g < groups.length; g++) {
    const end = g + 1 < groups.length ? groups[g + 1][0] : 97;
    for (let r = groups[g][0] + 1; r < end; r++) {
      const label = text(ctx, ws, `A${r}`);
      const raw = text(ctx, ws, `C${r}`);
      if (!label && !raw) continue;
      if (!label || !raw) throw new PriceImportError(`PHỤ THU AN NINH & HẢI QUAN!A${r}/C${r}: thiếu tên hoặc mức phụ thu.`);
      out.push({ group: groups[g][2], label, raw, ...parseSurcharge(raw), src: `PHỤ THU AN NINH & HẢI QUAN!C${r}` });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ notes */

function notes(ctx: Ctx): PriceNote[] {
  const out: PriceNote[] = [];
  for (const ws of ctx.wb.worksheets) {
    if (/^ZONE|VSVX/.test(ws.name.trim())) continue; // lookup sheets: no free text worth keeping
    const used = ctx.used.get(ws.name) ?? new Set<string>();
    const maxCol = Math.min(ws.columnCount, 40);
    for (let r = 1; r <= ws.rowCount; r++) {
      for (let c = 1; c <= maxCol; c++) {
        const cell = ws.getCell(r, c);
        if (cell.isMerged && cell.master.address !== cell.address) continue;
        if (used.has(cell.address)) continue;
        const v = rawValue(cell);
        if (typeof v !== "string") continue;
        const t = v.normalize("NFC").trim();
        if (t.length < 12 || /^ELLIE LOGISTICS/i.test(t)) continue;
        out.push({ sheet: ws.name.trim(), src: `${ws.name.trim()}!${cell.address}`, text: t });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------- main */

export async function parseEllieWorkbook(data: ArrayBuffer | Uint8Array): Promise<ParsedPriceList> {
  const { default: Excel } = await import("exceljs");
  const wb = new Excel.Workbook();
  try {
    await wb.xlsx.load(data as ArrayBuffer);
  } catch {
    throw new PriceImportError("Không mở được tệp. Cần tệp Excel .xlsx.");
  }
  const ctx: Ctx = { wb, used: new Map() };
  const tables = [...STEP_SPECS.map((s) => stepTable(ctx, s)), ...GRID_SPECS.map((s) => gridTable(ctx, s))];
  const z = zones(ctx);
  const sc = surcharges(ctx);
  return { sheets: wb.worksheets.map((w) => w.name.trim()), tables, zones: z, surcharges: sc, notes: notes(ctx) };
}

// Exported for tests that walk the raw workbook independently of the specs.
export const __test = { rawValue, colLetter, colNumber, STEP_SPECS, GRID_SPECS };
