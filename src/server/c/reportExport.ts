import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { C_STATUS, type CStatus } from "@/lib/c/labels";
import { ServiceError, audit, type Actor, type StaffActor } from "../audit";
import { getSettings, num, type Db, type Queryable, asActor } from "../db";
import { agencyScope, flushOutboundAlerts, n, staff } from "./core";
import { custodyChain } from "./custody";
import { agencyStatement, periodReport, validateDateRange } from "./ledger";
import { orderDetail } from "./orders";
import { isOwner } from "./pii";

// Times in exports are Vietnam time, like the day cut that selects the rows (audit 21/11/2026: they printed UTC,
// so an order made at 06:00 on the 21st showed 23:00 on the 20th). "YYYY-MM-DD HH:mm:ss".
const VN_TIME = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
export function vnTime(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : VN_TIME.format(d);
}

const safeCell = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  return /^\s*[=+\-@\t\r\n]/.test(v) ? `'${v}` : v;
};

const MAX_SHEET_ROWS = 2000;

/* ------------------------------------------------- unit 10a (D4): export guard */

// Who downloaded it, when and which request: printed on every sheet header/footer and PDF page, and kept in the
// audit row, so a leaked file points back to one export.
export type Watermark = { email: string; at: string; requestId: string };
export const watermarkText = (w: Watermark) => `${w.email} · ${w.at} · ${w.requestId}`;
// Each allowed export writes a "started" row before the file is built; the cap counts those rows. The count and
// the row are written under a lock on the account, so requests sent in parallel cannot all see "0 used".
// A file that then fails to build still uses its slot (safer than an export that never counts).
export const EXPORT_STARTED = "c.export.started";

// Daily cap per account (setting c_export_daily_cap, Vietnam day). Returns the watermark for this export.
export async function exportGuard(q: Db, actor: StaffActor, action: string, detail: Record<string, unknown> = {}): Promise<Watermark> {
  q = asActor(q, actor);
  const cap = num(await getSettings(q), "c_export_daily_cap") || 20;
  const requestId = randomUUID();
  const email = await q.transaction(async (tx) => {
    const me = await tx.query<{ email: string }>("select email from staff_users where id = $1 for update", [actor.id]);
    const used = await tx.query<{ n: number }>(
      `select count(*)::int as n from audit_log where actor_id = $1 and action = $2
       and at >= (date_trunc('day', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh')`,
      [actor.id, EXPORT_STARTED],
    );
    if (n(used.rows[0].n) >= cap) return null;
    await audit(tx, actor, EXPORT_STARTED, null, "success", { ...detail, export: action, requestId });
    return me.rows[0]?.email ?? `#${actor.id}`;
  });
  if (email === null) {
    await audit(q, actor, action, null, "failure", { ...detail, reason: "daily_cap", cap });
    throw new ServiceError(`Bạn đã xuất dữ liệu ${cap} lần hôm nay (giới hạn mỗi ngày). Nhờ chủ hệ thống nếu cần thêm.`, "locked");
  }
  const w = { email, at: `${vnTime(new Date())} (giờ VN)`, requestId };
  // Unit 11: every export reaches the owner's alert channel (who, what, request id; no customer data).
  flushOutboundAlerts([{ kind: "security", message: `Xuất dữ liệu (${action}) bởi ${w.email}, mã yêu cầu ${w.requestId}.` }]);
  return w;
}

function stampWorkbook(wb: ExcelJS.Workbook, w?: Watermark) {
  if (!w) return;
  const t = watermarkText(w).replace(/&/g, "&&");
  wb.eachSheet((ws) => {
    ws.headerFooter.oddHeader = `&L${t}`;
    ws.headerFooter.oddFooter = `&L${t}&RTrang &P/&N`;
  });
}
const MAX_ZIP_PDFS = 100;

// Spec Flow 2.6: Full-order binary PDF dossier, multi-sheet Excel (.xlsx), and bundled ZIP
// containing the Excel summary + per-order PDF documents for Daily / Weekly / Monthly reporting.
// Strictly enforces agency isolation, Owner-Only Customer PII, date range caps, and explicit truncation notices.

function pdfSafe(text: unknown): string {
  // Standard PDF Type1 Helvetica supports WinAnsi (Latin-1); normalize Vietnamese diacritics cleanly
  // so PDF generation is 100% deterministic, fast, and requires zero external font binaries on serverless.
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function buildOrderPdf(q: Queryable, actor: Actor, code: string, wm?: Watermark): Promise<Uint8Array> {
  q = asActor(q, actor);
  const detail = await orderDetail(q, actor, code);
  // Use canonical normalized detail.code so spaces/lowercase in raw URL never cause 404 mismatch!
  const moves = await custodyChain(q, actor, detail.code);

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  let page = doc.addPage([595.28, 841.89]); // A4
  let y = 795;

  const ensureSpace = (needed = 24) => {
    if (y < needed + 40) {
      page = doc.addPage([595.28, 841.89]);
      y = 795;
    }
  };

  const drawLine = (text: string, size = 10, isBold = false, color = rgb(0.08, 0.14, 0.2)) => {
    ensureSpace(size + 8);
    const safe = pdfSafe(text);
    const maxChars = Math.floor(500 / (size * 0.54));
    const chunks = safe.length <= maxChars ? [safe] : (safe.match(new RegExp(`.{1,${maxChars}}(\\s|$)|.{1,${maxChars}}`, "g")) ?? [safe]);
    for (const chunk of chunks) {
      ensureSpace(size + 6);
      page.drawText(chunk.trim(), { x: 44, y, size, font: isBold ? bold : font, color });
      y -= size + 5;
    }
  };

  const section = (title: string) => {
    y -= 6;
    ensureSpace(32);
    page.drawRectangle({ x: 42, y: y - 4, width: 511, height: 18, color: rgb(0.9, 0.96, 0.99) });
    page.drawText(pdfSafe(title), { x: 48, y: y + 1, size: 10.5, font: bold, color: rgb(0.0, 0.24, 0.35) });
    y -= 22;
  };

  // Header band
  page.drawRectangle({ x: 0, y: 780, width: 595.28, height: 62, color: rgb(0.004, 0.235, 0.345) });
  page.drawText("PARCELFORWARD - HO SO CHUNG TU DON HANG", { x: 44, y: 814, size: 13.5, font: bold, color: rgb(1, 1, 1) });
  page.drawText(pdfSafe(`Ma don: ${detail.code}  |  Trang thai: ${detail.statusVi}  |  Xuat luc: ${vnTime(new Date()).slice(0, 16)} (gio VN)`), {
    x: 44, y: 794, size: 9.5, font, color: rgb(0.83, 0.95, 0.99),
  });
  y = 758;

  section("1. THONG TIN CHUNG & DAI LY");
  drawLine(`Dai ly xu ly hien tai: ${detail.agency.code} - ${detail.agency.name}  |  Dai ly tao goc: ${detail.originAgency.code} - ${detail.originAgency.name}`);
  drawLine(`Tuyen van chuyen: ${detail.route.code} - ${detail.route.name}${detail.international && detail.intl ? ` (${detail.intl.countryVi})` : ""}`);
  drawLine(`Nguoi phu trach (PIC): ${detail.pic ?? "-"}  |  Tao boi: ${detail.createdBy}  |  Ngay tao: ${vnTime(detail.createdAt)}`);
  drawLine(`Cuoc bao gia / chot: ${detail.feeVnd !== null ? `${detail.feeVnd.toLocaleString("en-US")} VND` : "-"}  |  Thu ho (COD): ${detail.codVnd.toLocaleString("en-US")} VND  |  Nguoi tra cuoc: ${detail.payer ?? "-"}`);
  if (detail.sender) drawLine(`Nguoi gui: ${detail.sender.name} | SDT: ${detail.sender.phone} | Dia chi: ${detail.sender.address}`);
  if (detail.receiver) drawLine(`Nguoi nhan: ${detail.receiver.name} | SDT: ${detail.receiver.phone} | Tinh/TP: ${detail.receiver.province} | Dia chi: ${detail.receiver.address}`);
  if (detail.intl?.ellieTracking) drawLine(`Ma van don quoc te: ${detail.intl.ellieTracking}`);

  section("2. DOI CHIEU 3 CHIEU (LOP 1 KHACH KHAI vs LOP 2 KHO KIEM)");
  drawLine(detail.declared
    ? `Khach khai: ${detail.declared.parcels} kien | ${detail.declared.items} mon | ${detail.declared.weightKg} kg (luc ${detail.declared.at ? vnTime(detail.declared.at) : "-"})`
    : "Khach khai: (chua khai hoac dang che dem mu)");
  drawLine(detail.checked
    ? `Kho kiem:   ${detail.checked.parcels} kien | ${detail.checked.items} mon | ${detail.checked.weightKg} kg (luc ${detail.checked.at ? vnTime(detail.checked.at) : "-"})${detail.checked.weightWarning ? " [CANH BAO LECH CAN]" : ""}`
    : "Kho kiem:   (chua kiem)");
  if (detail.blockReason) drawLine(`Ly do chan: ${detail.blockReason}`, 10, true, rgb(0.7, 0.1, 0.1));
  if (detail.resolution) drawLine(`Xu ly mo khoa: ${detail.resolution.text} (${detail.resolution.by})`, 10, false, rgb(0.05, 0.45, 0.2));

  section("3. DANH SACH KIEN & THUNG GOM");
  drawLine(`Ma kien (${detail.parcels.length}): ${detail.parcels.map((p) => `${p.code} [${p.holder || "-"}]`).join(", ") || "-"}`);
  drawLine(`Thung gom (${detail.boxes.length}): ${detail.boxes.map((b) => `${b.code} (${b.parcels} kien, ${b.status})`).join(", ") || "-"}`);

  section("4. CHUOI BAN GIAO TRACH NHIEM (CUSTODY CHAIN)");
  if (!moves.length) drawLine("Chua co bien dong chuyen giao.");
  for (const m of moves) {
    drawLine(`- ${vnTime(m.at)} | ${m.subject}: ${m.from} -> ${m.to} (${m.reason}${m.handoverId ? `, HO#${m.handoverId}` : ""}${m.tripCode ? `, ${m.tripCode}` : ""})`, 9);
  }

  section("5. SU CO & THANH TOAN KHACH (SO 1)");
  if (detail.incidents.length) {
    for (const i of detail.incidents) {
      drawLine(`- Su co #${i.id} [${i.type} / ${i.status}]: ${i.note} | Giai quyet: ${i.resolution ?? "-"}`, 9);
    }
  } else {
    drawLine("Khong co su co nao.", 9.5);
  }
  drawLine(`Thu cuoc khach (${detail.custLedger.length} lan): Tong da thu ${detail.custLedger.reduce((s, l) => s + l.amountVnd, 0).toLocaleString("en-US")} VND | Con lai: ${detail.custBalanceVnd.toLocaleString("en-US")} VND`, 9.5);

  section("6. NHAT KY BAT BIEN (AUDIT LOG)");
  const omitted = Math.max(0, detail.history.length - 25);
  if (omitted > 0) {
    drawLine(`(Hien thi 25 ban ghi gan nhat; da an ${omitted} ban ghi truoc do - xem day du tren he thong.)`, 8.5, false, rgb(0.4, 0.45, 0.5));
  }
  for (const h of detail.history.slice(-25)) {
    drawLine(`- ${vnTime(h.at)} | ${h.actor} | ${h.action} (${h.outcome})`, 8.5);
  }

  if (wm) for (const p of doc.getPages()) p.drawText(pdfSafe(`Xuat boi ${watermarkText(wm)}`), { x: 44, y: 18, size: 7, font, color: rgb(0.45, 0.5, 0.55) });
  return doc.save();
}

export async function periodOrderRows(q: Queryable, actor: Actor, from: string, to: string, maxDays = 93) {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  const owner = isOwner(a);
  const scope = agencyScope(a);
  validateDateRange(from, to, maxDays);
  const args: unknown[] = [from, to];
  if (scope !== null) args.push(scope);
  // SWE optimization (EGM #4): grouped LEFT JOIN backed by c_ledger_customer(order_code) index,
  // fetching MAX_SHEET_ROWS + 1 to detect truncation accurately without silent financial mismatch.
  const { rows } = await q.query<Record<string, unknown>>(
    `with page as (
       select o.code, o.status, o.agency_id, o.origin_agency_id, o.route_id,
              o.sender_name, o.sender_phone, o.receiver_name, o.receiver_province,
              o.declared_parcels, o.checked_parcels, o.checked_weight_kg, o.declared_weight_kg,
              o.fee_vnd, o.cod_vnd, o.created_at, o.delivered_at
       from c_orders o
       where o.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
         and o.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')
         ${scope !== null ? "and o.agency_id = $3" : ""}
       order by o.created_at desc
       limit ${MAX_SHEET_ROWS + 1}
     ),
     paid as (
       select l.order_code, coalesce(sum(l.amount_vnd), 0)::bigint as cust_paid
       from c_ledger_customer l
       where l.order_code in (select code from page)
       group by l.order_code
     )
     select p.*, a.code as agency_code, oa.code as origin_agency_code, r.code as route_code,
            coalesce(pd.cust_paid, 0)::bigint as cust_paid
     from page p
     join agencies a on a.id = p.agency_id
     join agencies oa on oa.id = p.origin_agency_id
     join routes r on r.id = p.route_id
     left join paid pd on pd.order_code = p.code
     order by p.created_at desc`,
    args,
  );
  const truncated = rows.length > MAX_SHEET_ROWS;
  const items = rows.slice(0, MAX_SHEET_ROWS).map((r) => ({
    code: String(r.code),
    status: C_STATUS[String(r.status) as CStatus]?.vi ?? String(r.status),
    agencyCode: String(r.agency_code),
    originAgencyCode: String(r.origin_agency_code),
    routeCode: String(r.route_code),
    senderName: owner ? String(r.sender_name ?? "") : "Đã ẩn",
    senderPhone: owner ? String(r.sender_phone ?? "") : "Đã ẩn",
    receiverName: owner ? String(r.receiver_name ?? "") : "Đã ẩn",
    receiverProvince: String(r.receiver_province ?? ""),
    parcels: n(r.checked_parcels ?? r.declared_parcels ?? 0),
    weightKg: Number(r.checked_weight_kg ?? r.declared_weight_kg ?? 0),
    feeVnd: n(r.fee_vnd ?? 0),
    custPaidVnd: n(r.cust_paid ?? 0),
    codVnd: n(r.cod_vnd ?? 0),
    createdAt: vnTime(r.created_at),
    deliveredAt: vnTime(r.delivered_at),
  }));
  return { items, truncated };
}

export async function buildPeriodExcelBuffer(
  q: Queryable,
  actor: Actor,
  from: string,
  to: string,
  preloaded?: { items: Awaited<ReturnType<typeof periodOrderRows>>["items"]; truncated: boolean },
  wm?: Watermark,
): Promise<Buffer> {
  q = asActor(q, actor);
  const a = staff(actor, ["admin", "manager"]);
  const scope = agencyScope(a);
  validateDateRange(from, to, 93);
  const summary = await periodReport(q, actor, from, to);
  const { items: orders, truncated: ordersTruncated } = preloaded ?? (await periodOrderRows(q, actor, from, to, 93));

  const args: unknown[] = [from, to];
  if (scope !== null) args.push(scope);
  const ledger2Raw = (await q.query<Record<string, unknown>>(
    `select l.id, ag.code as agency_code, ag.name as agency_name, l.kind, l.amount_vnd, l.trip_code, l.box_code, l.note, l.created_at
     from c_ledger_agency l join agencies ag on ag.id = l.agency_id
     where l.created_at >= ($1::date::timestamp at time zone 'Asia/Ho_Chi_Minh')
       and l.created_at < (($2::date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh')
       ${scope !== null ? "and l.agency_id = $3" : ""}
     order by l.id desc limit ${MAX_SHEET_ROWS + 1}`,
    args,
  )).rows;
  const ledger2Truncated = ledger2Raw.length > MAX_SHEET_ROWS;
  const ledger2 = ledger2Raw.slice(0, MAX_SHEET_ROWS);

  const wb = new ExcelJS.Workbook();
  wb.creator = "Harmony";
  wb.created = new Date();

  const s1 = wb.addWorksheet("Tong hop Dai ly");
  s1.addRow([`Báo cáo đối soát từ ${from} đến ${to}`]).font = { bold: true, size: 13 };
  if (ordersTruncated || ledger2Truncated) {
    s1.addRow([`LƯU Ý ĐỐI SOÁT: Tổng hợp ở Sheet 1 tính trên TOÀN BỘ kỳ; Sheet chi tiết giới hạn tối đa ${MAX_SHEET_ROWS.toLocaleString("vi-VN")} dòng mới nhất — hãy chia nhỏ khoảng ngày nếu cần xuất toàn bộ chi tiết.`]).font = { italic: true, color: { argb: "FFB00020" } };
  } else {
    s1.addRow([]);
  }
  const h1 = s1.addRow([
    "Mã đại lý", "Tên đại lý", "Đơn tạo", "Đơn đã giao", "Thùng niêm phong",
    "Cước gom (VND)", "Đại lý đã trả (VND)", "Công nợ hiện tại (VND)", "Thu hộ đã thu (VND)", "Thu hộ đã trả khách (VND)",
  ]);
  h1.font = { bold: true };
  for (const r of summary) {
    s1.addRow([safeCell(r.agencyCode), safeCell(r.agencyName), r.ordersCreated, r.ordersDelivered, r.boxesSealed, r.freightVnd, r.paidVnd, r.balanceVnd, r.codCollectedVnd, r.codPaidVnd]);
  }
  s1.columns.forEach((c) => { c.width = 20; });

  const s2 = wb.addWorksheet("Chi tiet Don hang");
  const h2 = s2.addRow([
    "Mã đơn", "Trạng thái", "ĐL xử lý", "ĐL gốc", "Tuyến",
    "Người gửi", "SĐT gửi", "Người nhận", "Tỉnh/TP nhận",
    "Số kiện", "Cân nặng (kg)", "Cước khách (VND)", "Khách đã trả (VND)", "Thu hộ COD (VND)", "Ngày tạo", "Ngày giao",
  ]);
  h2.font = { bold: true };
  for (const o of orders) {
    s2.addRow([
      safeCell(o.code), safeCell(o.status), safeCell(o.agencyCode), safeCell(o.originAgencyCode), safeCell(o.routeCode),
      safeCell(o.senderName), safeCell(o.senderPhone), safeCell(o.receiverName), safeCell(o.receiverProvince),
      o.parcels, o.weightKg, o.feeVnd, o.custPaidVnd, o.codVnd, o.createdAt, o.deliveredAt,
    ]);
  }
  if (ordersTruncated) {
    s2.addRow([`[ĐÃ CẮT BỚT TẠI ${MAX_SHEET_ROWS} DÒNG — CHIA NHỎ KHOẢNG NGÀY ĐỂ XUẤT HẾT]`]).font = { bold: true, color: { argb: "FFB00020" } };
  }
  s2.columns.forEach((c) => { c.width = 18; });

  const s3 = wb.addWorksheet("So Cong no Chu-Dai ly");
  const h3 = s3.addRow(["ID", "Mã ĐL", "Tên ĐL", "Loại", "Số tiền (VND)", "Chuyến gom", "Mã thùng", "Ghi chú", "Thời điểm"]);
  h3.font = { bold: true };
  for (const l of ledger2) {
    s3.addRow([n(l.id), safeCell(String(l.agency_code)), safeCell(String(l.agency_name)), safeCell(String(l.kind)), n(l.amount_vnd), safeCell(String(l.trip_code ?? "")), safeCell(String(l.box_code ?? "")), safeCell(String(l.note ?? "")), vnTime(l.created_at)]);
  }
  if (ledger2Truncated) {
    s3.addRow([`[ĐÃ CẮT BỚT TẠI ${MAX_SHEET_ROWS} DÒNG — CHIA NHỎ KHOẢNG NGÀY ĐỂ XUẤT HẾT]`]).font = { bold: true, color: { argb: "FFB00020" } };
  }
  s3.columns.forEach((c) => { c.width = 19; });
  stampWorkbook(wb, wm);

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}

export async function buildPeriodZipBundle(q: Queryable, actor: Actor, from: string, to: string, wm?: Watermark): Promise<{ buf: Buffer; rows: number }> {
  q = asActor(q, actor);
  validateDateRange(from, to, 31);
  const loaded = await periodOrderRows(q, actor, from, to, 31);
  const xlsx = await buildPeriodExcelBuffer(q, actor, from, to, loaded, wm);

  const zip = new JSZip();
  zip.file(`bao-cao-${from}-${to}.xlsx`, xlsx);
  const pdfFolder = zip.folder("chung-tu-pdf")!;
  const slice = loaded.items.slice(0, MAX_ZIP_PDFS);
  // Bounded concurrency (5 PDFs at a time) cuts serverless wall-clock latency by ~4-5x while keeping pool pressure low.
  const CONCURRENCY = 5;
  for (let i = 0; i < slice.length; i += CONCURRENCY) {
    const batch = slice.slice(i, i + CONCURRENCY);
    const rendered = await Promise.all(batch.map(async (o) => ({ code: o.code, bytes: await buildOrderPdf(q, actor, o.code, wm) })));
    for (const r of rendered) pdfFolder.file(`${r.code}.pdf`, r.bytes);
  }
  if (loaded.items.length > MAX_ZIP_PDFS || loaded.truncated) {
    zip.file(
      "LUU-Y.txt",
      `Kỳ báo cáo có ${loaded.truncated ? `hơn ${MAX_SHEET_ROWS}` : loaded.items.length} đơn hàng. File Excel chứa tối đa ${MAX_SHEET_ROWS} đơn mới nhất; thư mục chung-tu-pdf kèm theo ${MAX_ZIP_PDFS} hồ sơ PDF mới nhất để đảm bảo tốc độ và giới hạn tải. Để tải thêm, hãy chia nhỏ khoảng ngày.\r\n`,
    );
  }
  return { buf: await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }), rows: loaded.items.length };
}

const KIND_VI: Record<string, string> = { freight: "Cước gom", payment: "Đại lý trả", adjustment: "Điều chỉnh" };

// Unit 09: agency statement workbook; same numbers as the screen (agencyStatement). Returns the row count for the audit.
export async function buildStatementExcel(q: Queryable, actor: Actor, agencyId: number, from: string, to: string, wm?: Watermark): Promise<{ buf: Buffer; rows: number; agencyCode: string }> {
  q = asActor(q, actor);
  const st = await agencyStatement(q, actor, agencyId, from, to);
  const wb = new ExcelJS.Workbook();
  wb.creator = "Harmony";
  wb.created = new Date();
  const ws = wb.addWorksheet("Sao ke dai ly");
  ws.addRow([safeCell(`Sao kê công nợ ĐL ${st.agency.code} · ${st.agency.name}, từ ${from} đến ${to}`)]).font = { bold: true, size: 13 };
  ws.addRow(["Số dư đầu kỳ (VND)", st.openingVnd]);
  ws.addRow([]);
  ws.addRow(["Thời điểm", "Loại", "Chuyến gom", "Mã thùng", "Cân tính cước (kg)", "Giá (VND/kg)", "Số tiền (VND)", "Ghi chú"]).font = { bold: true };
  for (const l of st.lines) {
    ws.addRow([vnTime(l.at), KIND_VI[l.kind] ?? l.kind, safeCell(l.tripCode ?? ""), safeCell(l.boxCode ?? ""), l.billableKg ?? "", l.ratePerKgVnd ?? "", l.amountVnd, safeCell(l.note ?? "")]);
  }
  if (st.truncated) ws.addRow([`[CHỈ LIỆT KÊ ${st.lines.length}/${st.lineCount} DÒNG — CHIA NHỎ KHOẢNG NGÀY; TỔNG BÊN DƯỚI TÍNH ĐỦ]`]).font = { bold: true, color: { argb: "FFB00020" } };
  ws.addRow([]);
  ws.addRow(["Cước gom trong kỳ (VND)", st.freightVnd]);
  ws.addRow(["Đại lý trả trong kỳ (VND)", st.paymentsVnd]);
  ws.addRow(["Điều chỉnh trong kỳ (VND)", st.adjustmentsVnd]);
  ws.addRow(["Số dư cuối kỳ (VND)", st.closingVnd]).font = { bold: true };
  ws.columns.forEach((c) => { c.width = 20; });
  stampWorkbook(wb, wm);
  return { buf: Buffer.from(await wb.xlsx.writeBuffer()), rows: st.lines.length, agencyCode: st.agency.code };
}
