// @vitest-environment node
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { vnToday } from "@/lib/format";
import { boxBillableKg } from "@/lib/c/labels";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as dash from "@/server/c/dashboard";
import * as ld from "@/server/c/ledger";
import * as rt from "@/server/c/routes";
import * as st from "@/server/c/settings";
import * as pg from "@/server/c/pages";
import { buildStatementExcel } from "@/server/c/reportExport";
import { inspected, quoteAccepted } from "./flow-helpers";

// Unit 09: transfer switched on by the owner, current-agency manager only, before boxing; agency statement.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const declareInput = (): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "receiver", codVnd: 0, parcels: 1, weightKg: 5, items: [{ name: "Áo khoác", qty: 1 }],
  noProhibited: true, policyAccepted: true,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-9000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

async function received() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput());
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  await ho.pickup(db, u.tx01, code, view.pickupPayload!.split(":")[2], view.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
  for (const p of view.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  return code;
}

async function checked() {
  const code = await received();
  await co.startCheck(db, u.kho01, code);
  await inspected(db, u.kho01, code);
  await co.submitCheck(db, u.kho01, code, { parcels: 1, items: 1, weightKg: 5 });
  return code;
}

/** One order boxed, measured, sealed and loaded onto a new trip: posts one freight row. */
async function loadBox(m: { kg: number; l: number; w: number; h: number }) {
  const order = await checked();
  const { code: box } = await bx.createBox(db, u.kho01, { routeId });
  await bx.addToBox(db, u.kho01, box, order, 1);
  await bx.measureBox(db, u.kho01, box, m);
  await bx.sealBox(db, u.kho01, box, { sealNo: "SEAL-009", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
  const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
  await ho.receiveItem(db, u.xegom, load.id, box);
  await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
  return { box, trip };
}

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "ql02", "kho01", "tx01", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db)).find((r) => r.code === "HN-HCM")!.id;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

describe("transfer", () => {
  test("off until the owner turns it on; C_TRANSFER_ENABLED=0 wins over the setting", async () => {
    const code = await received();
    const go = () => co.transferOrderAgency(db, u.ql01, code, { toAgencyId: u.ql02.agencyId!, reason: "Quá tải" });
    await expect(go()).rejects.toThrow(/chưa được bật/);
    await expect(st.saveConsolidationSettings(db, u.ql01, { c_transfer_enabled: "1" })).rejects.toThrow();
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "1" });
    vi.stubEnv("C_TRANSFER_ENABLED", "0");
    await expect(go()).rejects.toThrow(/chưa được bật/);
    expect((await co.orderDetail(db, u.ql01, code)).canTransfer).toBe(false);
    vi.stubEnv("C_TRANSFER_ENABLED", "");
    expect((await co.orderDetail(db, u.ql01, code)).canTransfer).toBe(true);
    await expect(go()).resolves.toMatchObject({ toAgencyCode: "02" });
  }, 60_000);

  test("manager of another agency cannot transfer; refused after boxing", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "1" });
    const code = await checked();
    await expect(co.transferOrderAgency(db, u.ql02, code, { toAgencyId: u.ql02.agencyId!, reason: "Lấy đơn" })).rejects.toThrow(/Không tìm thấy/);
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, code, 1);
    await expect(co.transferOrderAgency(db, u.ql01, code, { toAgencyId: u.ql02.agencyId!, reason: "Quá tải" })).rejects.toThrow(/đóng thùng|vào thùng/);
    await expect(co.transferOrderAgency(db, u.owner, code, { toAgencyId: u.ql02.agencyId!, reason: "Quá tải" })).rejects.toThrow(/đóng thùng|vào thùng/);
    expect((await co.orderDetail(db, u.ql01, code)).agency.code).toBe("01");
  }, 60_000);

  test("the receiving agency's manager can transfer the order on again (here back to the origin)", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "1" });
    const code = await received();
    await co.transferOrderAgency(db, u.ql01, code, { toAgencyId: u.ql02.agencyId!, reason: "Kho 01 quá tải" });
    await co.transferOrderAgency(db, u.ql02, code, { toAgencyId: u.ql01.agencyId!, reason: "Trả lại" });
    expect(Number((await db.query<{ a: number }>("select agency_id as a from c_orders where code = $1", [code])).rows[0].a)).toBe(u.ql01.agencyId);
  });

  test("audit has from/to/reason; target managers notified; origin manager keeps a summary without customer fields", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "1" });
    const code = await received();
    await co.transferOrderAgency(db, u.ql01, code, { toAgencyId: u.ql02.agencyId!, reason: "Kho 01 quá tải" });

    const audit = (await db.query<{ detail: Record<string, unknown> }>("select detail from audit_log where action = 'c.order.transferred' and outcome = 'success' and order_code = $1", [code])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].detail).toMatchObject({ fromAgencyCode: "01", toAgencyCode: "02", originAgencyCode: "01", reason: "Kho 01 quá tải" });

    const notes = (await db.query<{ role: string; agency_id: number; message: string }>(
      "select u.role, u.agency_id, n.message from c_notifications n join staff_users u on u.id = n.user_id where n.kind = 'transferred' and n.subject = $1", [code],
    )).rows;
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((x) => x.role === "manager" && x.agency_id === u.ql02.agencyId)).toBe(true);
    expect(notes.some((x) => /Nguyễn|0909|Lê Lợi/.test(x.message))).toBe(false);
    expect((await db.query("select 1 from c_notifications where kind = 'transferred' and agency_id is not null")).rows).toHaveLength(0);

    await expect(co.orderDetail(db, u.ql01, code)).rejects.toThrow();
    const page = await pg.orderPageData(db, u.ql01, code);
    expect(page && "summary" in page).toBe(true);
    const s = (page as { summary: Awaited<ReturnType<typeof co.transferredOrderSummary>> }).summary;
    expect(s).toMatchObject({ code, originAgency: { code: "01" }, agency: { code: "02" }, feeVnd: 120000, transfer: { reason: "Kho 01 quá tải", from: "01" } });
    expect(JSON.stringify(s)).not.toMatch(/Nguyễn|0909|0912|Lê Lợi|Trần/);
    expect(Object.keys(s)).not.toEqual(expect.arrayContaining(["sender"]));
    // Staff of the origin agency and managers of an unrelated agency get nothing.
    await expect(co.transferredOrderSummary(db, u.kho01, code)).rejects.toThrow();
    await expect(co.transferredOrderSummary(db, u.ql02, code)).rejects.toThrow(/Không tìm thấy/);
    expect((await co.orderDetail(db, u.ql02, code)).originAgency.code).toBe("01");
  }, 60_000);
});

describe("freight and agency statement", () => {
  test("billable kg = max(actual, L×W×H/divisor); rate stored; route change only affects later rows", async () => {
    expect(boxBillableKg(3, 40, 30, 50, 5000)).toBe(12); // volumetric wins
    expect(boxBillableKg(20, 10, 10, 10, 5000)).toBe(20); // actual wins
    expect(boxBillableKg(2.2, 10, 10, 10, 5000)).toBe(2.5); // rounded up to 0.5 kg
    expect((await dash.listRoutes(db)).find((r) => r.code === "INTL-ELLIE")!.divisor).toBe(6000); // unchanged: Ellie sheets mostly use 6000

    const first = await loadBox({ kg: 3, l: 40, w: 30, h: 50 });
    await rt.updateRoute(db, u.owner, routeId, { name: "Hà Nội → TP.HCM", ratePerKgVnd: 15000, divisor: 5000 });
    const second = await loadBox({ kg: 20, l: 10, w: 10, h: 10 });
    const rows = (await db.query<{ box_code: string; billable_kg: string; rate_per_kg_vnd: number; amount_vnd: number }>(
      "select box_code, billable_kg, rate_per_kg_vnd, amount_vnd from c_ledger_agency where kind = 'freight' order by id",
    )).rows.map((r) => [r.box_code, Number(r.billable_kg), Number(r.rate_per_kg_vnd), Number(r.amount_vnd)]);
    expect(rows).toEqual([[first.box, 12, 10000, 120000], [second.box, 20, 15000, 300000]]);
  }, 120_000);

  test("closing = opening + lines = sum of c_ledger_agency; manager of another agency refused; Excel rows", async () => {
    const ag01 = u.ql01.agencyId!;
    // An older row (fixture) gives a non-zero opening balance.
    await db.query("insert into c_ledger_agency (agency_id, kind, amount_vnd, note, recorded_by, created_at) values ($1, 'freight', 50000, 'cũ', $2, now() - interval '90 days')", [ag01, u.owner.id]);
    const { box, trip } = await loadBox({ kg: 3, l: 40, w: 30, h: 50 });
    await ld.recordAgencyEntry(db, u.owner, { agencyId: ag01, kind: "payment", amountVnd: 70000, note: "CK" });
    await ld.recordAgencyEntry(db, u.owner, { agencyId: ag01, kind: "adjustment", amountVnd: -5000, note: "Giảm do thùng méo" });
    const today = vnToday();
    const day = (delta: number) => new Date(Date.parse(`${today}T00:00:00Z`) + delta * 86400_000).toISOString().slice(0, 10);
    const from = day(-30);

    const s = await ld.agencyStatement(db, u.ql01, ag01, from, today);
    expect(s.openingVnd).toBe(50000);
    expect(s.lines.map((l) => l.kind)).toEqual(["freight", "payment", "adjustment"]);
    expect(s.lines[0]).toMatchObject({ tripCode: trip, boxCode: box, billableKg: 12, ratePerKgVnd: 10000, amountVnd: 120000 });
    expect(s.closingVnd).toBe(s.openingVnd + s.lines.reduce((t, l) => t + l.amountVnd, 0));
    expect(s.closingVnd).toBe(50000 + 120000 - 70000 - 5000);
    const sum = Number((await db.query<{ t: string }>("select coalesce(sum(amount_vnd),0)::bigint as t from c_ledger_agency where agency_id = $1", [ag01])).rows[0].t);
    expect(s.closingVnd).toBe(sum);
    expect(s.freightVnd + s.paymentsVnd + s.adjustmentsVnd).toBe(s.lines.reduce((t, l) => t + l.amountVnd, 0));

    // A period before everything after it: closing is the opening of the next period.
    const early = await ld.agencyStatement(db, u.owner, ag01, day(-120), day(-31));
    expect(early).toMatchObject({ openingVnd: 0, closingVnd: 50000, lineCount: 1 });

    await expect(ld.agencyStatement(db, u.ql02, ag01, from, today)).rejects.toThrow(/Không tìm thấy/);
    await expect(buildStatementExcel(db, u.ql02, ag01, from, today)).rejects.toThrow(/Không tìm thấy/);
    await expect(ld.agencyStatement(db, u.kho01, ag01, from, today)).rejects.toThrow();
    await expect(ld.agencyStatement(db, u.ql01, ag01, today, from)).rejects.toThrow(/Ngày kết thúc/);

    const x = await buildStatementExcel(db, u.ql01, ag01, from, today);
    expect(x.rows).toBe(3);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.buf as unknown as ArrayBuffer);
    const cells = wb.worksheets[0].getSheetValues().flat().map(String);
    expect(cells).toContain(String(s.closingVnd));
    expect(cells).toContain(box);
  }, 120_000);
});
