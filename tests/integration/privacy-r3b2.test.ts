// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { cMediaPath } from "@/server/mediaStore";
import * as co from "@/server/c/orders";
import { inspected, quoteAccepted } from "./flow-helpers";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";
import * as lg from "@/server/c/ledger";
import * as dash from "@/server/c/dashboard";
import { searchTarget } from "@/server/c/search";
import * as pv from "@/server/c/privacy";

// C3 (plan 07, 06 §3): owner exports / erases one sender's data on request. Erase replaces personal
// fields with "đã xóa", purges the order's media, keeps codes, statuses, amounts and ledgers.

const PW = "demo-test-password-123";
const PHONE = "0912777888";
const SENDER = "Lê Văn Riêngtư";
const RECEIVER = "Phạm Thị Nhậnriêng";
const RPHONE = "0988555444";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;
let mediaSeq = 0;

const input = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: SENDER, senderAddress: "77 Ngõ Kín, Hà Nội",
  receiverName: RECEIVER, receiverPhone: RPHONE, receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "9 Đường Giấu, Quận 3",
  deliveryMode: "door", payer: "receiver", codVnd: 300000, parcels: 1, weightKg: 3, items: [{ name: "Sách", qty: 1 }],
  noProhibited: true, policyAccepted: true, ...over,
});

async function photo(actor: StaffActor, owner: string, purpose: md.Purpose, file = false) {
  const id = `00000000-0000-4000-8000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 3 });
  const path = cMediaPath(owner, id, "jpg");
  if (file) { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "abc"); }
  return { id, path };
}

async function declared(phone: string, over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: phone, senderName: over.senderName ?? SENDER, routeId });
  await co.declare(db, token, input(over));
  await quoteAccepted(db, u.ql01, code, token);
  return { code, token };
}

async function checked(phone: string, over: Partial<co.DeclareInput> = {}) {
  const o = await declared(phone, over);
  const view = (await co.customerView(db, o.token))!;
  await ho.pickup(db, u.tx01, o.code, view.pickupPayload!.split(":")[2], view.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
  for (const p of view.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  await co.startCheck(db, u.kho01, o.code);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels: 1, items: 1, weightKg: 3 });
  return o;
}

// Full journey to delivery with COD and freight, so the ledgers have rows.
async function delivered() {
  const o = await checked(PHONE);
  // A manager edit keeps old/new values in the order history; erase must hide those too.
  await co.editOrder(db, u.ql01, o.code, (await co.orderDetail(db, u.ql01, o.code)).version, { receiver_phone: "0988555445" }, "Khách báo sai số");
  const { code: box } = await bx.createBox(db, u.kho01, { routeId });
  await bx.addToBox(db, u.kho01, box, o.code, 1);
  await bx.measureBox(db, u.kho01, box, { kg: 3, l: 30, w: 30, h: 30 });
  await bx.sealBox(db, u.kho01, box, { sealNo: "S-1", mediaId: (await photo(u.kho01, `box:${box}`, "seal_departure")).id });
  const ext = (await bx.boxDetail(db, u.kho01, box)).extCode;
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
  const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
  await ho.receiveItem(db, u.xegom, load.id, ext);
  await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
  const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box}`], tripCode: trip });
  await ho.receiveItem(db, u.doitac, hand.id, ext, { sealNo: "S-1", mediaId: (await photo(u.doitac, `box:${box}`, "seal_arrival")).id });
  await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: false });
  await pa.deliver(db, u.doitac, o.code, { collectedVnd: 300000 });
  await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: 300000 });
  await co.recordCustomerPayment(db, u.ql01, o.code, { amountVnd: 25000, method: "Tiền mặt", note: "" });
  return { ...o, trip };
}

async function ledgerSums() {
  const r = await db.query<{ t: string }>(
    `select (select coalesce(sum(amount_vnd),0) from c_ledger_agency)::text || '/' || (select coalesce(sum(amount_vnd),0) from c_ledger_cod)::text
       || '/' || (select coalesce(sum(amount_vnd),0) from c_ledger_customer)::text || '/' || (select count(*) from audit_log)::text as t`,
  );
  return r.rows[0].t.split("/").slice(0, 3).join("/");
}

beforeEach(async () => {
  process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "media-c3-"));
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("data subject rights (C3)", () => {
  test("owner-only; export lists the sender's orders with personal fields and nobody else's", async () => {
    const a = await declared(PHONE);
    const other = await declared("0912000111", { senderName: "Người Khác", receiverName: "Người Nhận Khác" });
    await expect(pv.findSubject(db, u.ql01, PHONE)).rejects.toThrow(/quyền/);
    await expect(pv.exportSubject(db, u.ql01, PHONE)).rejects.toThrow(/quyền/);
    await expect(pv.eraseSubject(db, u.ql01, PHONE)).rejects.toThrow(/quyền/);

    const found = await pv.findSubject(db, u.owner, "+84 912 777 888");
    expect(found.map((o) => o.code)).toEqual([a.code]);
    const ex = await pv.exportSubject(db, u.owner, PHONE);
    const blob = JSON.stringify(ex);
    expect(ex.orders).toHaveLength(1);
    expect(ex.orders[0]).toMatchObject({ code: a.code, status: "declared", sender: { name: SENDER, phone: PHONE }, receiver: { name: RECEIVER, phone: RPHONE } });
    expect(blob).not.toContain(other.code);
    expect(blob).not.toContain("Người Khác");
    expect(blob).not.toMatch(/link_token_hash|pickup_code/);
    const audit = (await db.query<{ detail: unknown }>("select detail from audit_log where action = 'c.privacy.exported'")).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].detail)).not.toContain(PHONE);
    expect(JSON.stringify(audit[0].detail)).toContain(a.code);
  });

  test("erase blanks personal data everywhere, purges media, keeps codes, statuses and ledgers; in-progress orders are listed, not erased", async () => {
    const done = await delivered();
    const cancelled = await declared(PHONE);
    await co.cancelOrder(db, u.ql01, cancelled.code, "Khách đổi ý");
    const pending = await declared(PHONE);
    const other = await declared("0912000111", { senderName: "Người Khác", receiverName: "Người Nhận Khác" });
    const pic = await photo(u.ql01, `order:${done.code}`, "other", true);
    const otherPic = await photo(u.ql01, `order:${other.code}`, "other", true);
    const before = await ledgerSums();
    const feeBefore = (await co.orderDetail(db, u.owner, done.code)).feeVnd;

    const r = await pv.eraseSubject(db, u.owner, PHONE);
    expect(r.erased.sort()).toEqual([done.code, cancelled.code].sort());
    expect(r.pending).toEqual([{ code: pending.code, status: "declared" }]);
    expect(r.files).toBe(4); // the stored photo + the customer photos of both erased orders + the inspection photo
    expect(existsSync(pic.path)).toBe(false);
    expect(existsSync(otherPic.path)).toBe(true);

    // Ledgers and amounts unchanged; codes and statuses kept.
    expect(await ledgerSums()).toBe(before);
    const d = await co.orderDetail(db, u.owner, done.code);
    expect(d).toMatchObject({ status: "delivered", feeVnd: feeBefore, sender: { name: "đã xóa", phone: "đã xóa", address: "đã xóa" } });
    expect(d.receiver).toMatchObject({ name: "đã xóa", phone: "đã xóa", address: "đã xóa" });
    expect((await co.orderDetail(db, u.owner, cancelled.code)).status).toBe("cancelled");

    // Nowhere shows the old phone or names any more (pending order excluded: it was not erased).
    const secrets = [PHONE, SENDER, RECEIVER, RPHONE, "0988555445", "Ngõ Kín", "Đường Giấu"];
    const views = [
      d,
      await co.orderDetail(db, u.ql01, cancelled.code),
      (await co.listOrders(db, u.owner)).filter((o) => o.code !== pending.code),
      await co.customerView(db, done.token),
      await co.customerView(db, cancelled.token),
      await pa.partnerTrip(db, u.doitac, done.trip),
      lg.reportCsv(await lg.periodReport(db, u.owner, "2000-01-01", "2100-01-01"), "2000-01-01", "2100-01-01"),
      await lg.codBook(db, u.owner),
      await pv.exportSubject(db, u.owner, PHONE).then((x) => x.orders.filter((o) => o.code !== pending.code)),
    ];
    const blob = JSON.stringify(views);
    for (const s of secrets) expect(blob).not.toContain(s);
    // Search by the old phone finds only the still-pending order, never the erased ones.
    expect(await searchTarget(db, u.owner, PHONE)).toBe(`/ops/orders/${encodeURIComponent(pending.code)}`);
    expect((await co.listOrders(db, u.owner, { search: SENDER })).map((o) => o.code)).toEqual([pending.code]);

    // Other people untouched.
    expect((await co.orderDetail(db, u.owner, other.code)).sender?.name).toBe("Người Khác");

    // Audit: counts and codes only.
    const audit = (await db.query<{ detail: unknown }>("select detail from audit_log where action = 'c.privacy.erased'")).rows;
    expect(audit).toHaveLength(1);
    const ad = JSON.stringify(audit[0].detail);
    for (const s of secrets) expect(ad).not.toContain(s);
    expect(ad).toContain(done.code);

    // A second run erases nothing new.
    const again = await pv.eraseSubject(db, u.owner, PHONE);
    expect(again.erased).toEqual([]);
  });

  // Audit 21/11/2026: the old and new receiver details from a correction stayed in the append-only audit log, so
  // an erase could not remove them. They now live in c_pii_history, which the erase clears; the owner still sees
  // them in the order history until then.
  test("corrected receiver details are visible to the owner and gone from the database after an erase", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912777888", routeId });
    await co.declare(db, token, input({ receiverName: "Người Nhận Cũ", receiverPhone: "0988111222" }));
    await co.declare(db, token, input({ receiverName: "Người Nhận Mới", receiverPhone: "0988333444" }));
    const shown = JSON.stringify((await co.orderDetail(db, u.owner, code)).history);
    expect(shown).toContain("Người Nhận Cũ");
    expect(shown).toContain("0988333444");
    expect(JSON.stringify((await co.orderDetail(db, u.ql01, code)).history)).not.toContain("Người Nhận");
    const raw = async () => JSON.stringify((await db.query("select detail from audit_log where order_code = $1", [code])).rows);
    expect(await raw()).not.toContain("Người Nhận");

    await co.cancelOrder(db, u.ql01, code, "Khách không gửi nữa");
    await pv.eraseSubject(db, u.owner, "0912777888");
    expect(await raw()).not.toContain("0988");
    expect((await db.query("select 1 from c_pii_history where order_code = $1", [code])).rows).toHaveLength(0);
  });

  test("photos of an order under an open incident stay as evidence after an erase; the text is erased", async () => {
    const { code } = await declared("0912666555");
    const pic = await photo(u.ql01, `order:${code}`, "incident", true);
    await md.reportIncident(db, u.ql01, { subject: `order:${code}`, type: "damaged", note: "Khách khiếu nại móp hộp", mediaId: pic.id });
    await co.cancelOrder(db, u.ql01, code, "Khách hủy");
    const r = await pv.eraseSubject(db, u.owner, "0912666555");
    expect(r.evidenceHeld).toEqual([code]);
    expect(existsSync(pic.path)).toBe(true);
    expect((await db.query<{ receiver_name: string }>("select receiver_name from c_orders where code = $1", [code])).rows[0].receiver_name).not.toBe(RECEIVER);
  });
});

