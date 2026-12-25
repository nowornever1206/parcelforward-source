// @vitest-environment node
import { vnToday } from "@/lib/format";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import { inspected, quoteAccepted } from "./flow-helpers";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";
import * as lg from "@/server/c/ledger";
import * as dash from "@/server/c/dashboard";

// Multi-agency consolidation on a real PostgreSQL (PGlite in memory). No mocks: every rule goes
// through the same service functions the screens call.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

async function as(email: string) {
  return (await login(db, email, PW)).user;
}

const declareInput = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "receiver", codVnd: 500000, parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }, { name: "Giày", qty: 1 }],
  noProhibited: true, policyAccepted: true, ...over,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-8000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

// Customer declared, driver picked up both parcels, warehouse received them.
async function orderAtAgency(over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput(over));
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  const pin = view.pickupPayload!.split(":")[2];
  await ho.pickup(db, u.tx01, code, pin, view.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
  for (const p of view.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  return { code, token, parcels: view.parcels };
}

async function checkedOrder(over: Partial<co.DeclareInput> = {}) {
  const o = await orderAtAgency(over);
  await co.startCheck(db, u.kho01, o.code);
  const d = declareInput(over);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels: d.parcels, items: d.items.reduce((t, i) => t + i.qty, 0), weightKg: d.weightKg });
  return o;
}

async function sealedBox(orderCode: string, parcels: number, agencyStaff = u.kho01) {
  const { code } = await bx.createBox(db, agencyStaff, { routeId });
  await bx.addToBox(db, agencyStaff, code, orderCode, parcels);
  await bx.measureBox(db, agencyStaff, code, { kg: 7, l: 50, w: 40, h: 30 });
  const m = await photo(agencyStaff, `box:${code}`, "seal_departure");
  await bx.sealBox(db, agencyStaff, code, { sealNo: "SEAL-001", mediaId: m });
  return code;
}

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "kho02", "tx02", "xegom", "doitac"]) u[e] = await as(`${e}@demo.test`);
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("setup", () => {
  test("demo agencies, roles and a sample route exist; sessions carry the agency", async () => {
    expect((await dash.listAgencies(db)).map((a) => a.code)).toEqual(["01", "02"]);
    expect(u.ql01.role).toBe("manager");
    expect(u.ql01.agencyId).toBeTruthy();
    expect(u.doitac.role).toBe("partner");
    expect((await dash.listRoutes(db))[0].rateIsSample).toBe(true);
  });
});

describe("customer link (layer 1) and edit lock", () => {
  test("customer declares, can edit until the warehouse starts checking, then it is locked", async () => {
    const { code, token } = await orderAtAgency();
    await co.declare(db, token, declareInput({ receiverAddress: "99 Nguyễn Huệ" })); // still editable after receive
    await expect(co.declare(db, token, declareInput({ parcels: 3 }))).rejects.toThrow(/không đổi được số kiện/);
    await co.startCheck(db, u.kho01, code);
    await expect(co.declare(db, token, declareInput())).rejects.toThrow(/đã khóa/);
    const v = (await co.customerView(db, token))!;
    expect(v.editable).toBe(false);
  });

  test("an invalid or unknown link is refused", async () => {
    await expect(co.declare(db, "nope", declareInput())).rejects.toThrow(/Link không hợp lệ/);
    expect(await co.customerView(db, "nope")).toBeNull();
  });
});

describe("pickup and two-sided handover", () => {
  test("wrong pickup PIN is refused; correct PIN moves parcels to the driver", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await co.declare(db, token, declareInput());
    await quoteAccepted(db, u.ql01, code, token);
    const v = (await co.customerView(db, token))!;
    await expect(ho.pickup(db, u.tx01, code, "000000", v.parcels)).rejects.toThrow(/Mã nhận hàng không đúng/);
    await expect(ho.pickup(db, u.tx02, code, v.pickupPayload!.split(":")[2], v.parcels)).rejects.toThrow(/Không tìm thấy/); // other agency's driver
    await ho.pickup(db, u.tx01, code, v.pickupPayload!.split(":")[2], v.parcels);
    expect((await ho.parcelsHeldBy(db, u.tx01)).sort()).toEqual([...v.parcels].sort());
  });

  test("handover is not done until the receiver confirms; missing parcels block the order and open an incident", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await co.declare(db, token, declareInput());
    await quoteAccepted(db, u.ql01, code, token);
    const v = (await co.customerView(db, token))!;
    await ho.pickup(db, u.tx01, code, v.pickupPayload!.split(":")[2], v.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
    expect((await co.orderDetail(db, u.ql01, code)).status).toBe("picked_up"); // pending: not handed over yet
    await expect(ho.receiveItem(db, u.kho02, id, v.parcels[0])).rejects.toThrow(); // other agency cannot receive
    await expect(ho.receiveItem(db, u.tx01, id, v.parcels[0])).rejects.toThrow(/bên nhận/); // giver cannot confirm itself
    await ho.receiveItem(db, u.kho01, id, v.parcels[0]);
    await expect(ho.confirmHandover(db, u.kho01, id, { allowMissing: false })).rejects.toThrow(/Còn thiếu 1/);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: true });
    const d = await co.orderDetail(db, u.ql01, code);
    expect(d.status).toBe("blocked");
    expect(d.blockReason).toMatch(/Thiếu kiện/);
    expect(d.incidents.some((i) => i.type === "missing")).toBe(true);
    expect((await dash.notifications(db, u.ql01)).items.some((n) => n.kind === "blocked")).toBe(true);
    expect(d.pic).toBe("Kho ĐL01");
  });
});

describe("three-way check and hard block", () => {
  test("count mismatch blocks the next step until the manager resolves; blind count hides the declaration", async () => {
    const { code } = await orderAtAgency();
    await co.startCheck(db, u.kho01, code);
    const blind = await co.orderDetail(db, u.kho01, code);
    expect(blind.blind).toBe(true);
    expect(blind.declared).toBeNull();
    expect((await co.orderDetail(db, u.ql01, code)).declared?.items).toBe(3);

    await inspected(db, u.kho01, code);
    const r = await co.submitCheck(db, u.kho01, code, { parcels: 2, items: 2, weightKg: 6 });
    expect(r.blocked).toBe(true);
    const box = await bx.createBox(db, u.kho01, { routeId });
    await expect(bx.addToBox(db, u.kho01, box.code, code, 1)).rejects.toThrow(/không bị chặn/);
    await expect(co.resolveBlock(db, u.kho01, code, { mode: "approve", reason: "x" })).rejects.toThrow(); // staff cannot unblock
    await expect(co.resolveBlock(db, u.ql02, code, { mode: "approve", reason: "x" })).rejects.toThrow(/Không tìm thấy/); // other agency
    await co.resolveBlock(db, u.ql01, code, { mode: "approve", reason: "Khách xác nhận gửi 2 món" });
    expect((await co.orderDetail(db, u.ql01, code)).status).toBe("checked");
    await bx.addToBox(db, u.kho01, box.code, code, 2);
    expect((await co.orderDetail(db, u.ql01, code)).status).toBe("boxed");
  });

  test("weight difference above the tolerance only warns", async () => {
    const { code } = await orderAtAgency();
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    const r = await co.submitCheck(db, u.kho01, code, { parcels: 2, items: 3, weightKg: 9 });
    expect(r.blocked).toBe(false);
    expect(r.weightWarning).toBe(true);
  });

  test("after lock only the manager edits, with a reason; old and new values are kept", async () => {
    const { code } = await checkedOrder();
    const d = await co.orderDetail(db, u.ql01, code);
    await expect(co.editOrder(db, u.kho01, code, d.version, { receiver_phone: "0909000000" }, "sửa")).rejects.toThrow(/quyền/);
    await expect(co.editOrder(db, u.ql01, code, d.version, { receiver_phone: "0909000000" }, "")).rejects.toThrow(/lý do/);
    // Unit 10a (M4): a manager's receiver change after checking waits for the owner; the owner's approval applies it.
    await co.editOrder(db, u.ql01, code, d.version, { receiver_phone: "0909000000" }, "Khách báo đổi số");
    await expect(co.editOrder(db, u.ql01, code, d.version, { receiver_phone: "0909111111" }, "lần 2")).rejects.toThrow(/đang chờ chủ hệ thống duyệt/);
    await co.decidePiiChange(db, u.owner, code, true);
    await expect(co.editOrder(db, u.ql01, code, d.version, { receiver_phone: "0909111111" }, "lần 2")).rejects.toThrow(/người khác cập nhật/);
    const hMgr = (await co.orderDetail(db, u.ql01, code)).history.find((x) => x.action === "c.order.pii_change_approved")!;
    expect(hMgr.detail).toMatchObject({ changes: [{ field: "receiver_phone", from: "Đã ẩn", to: "Đã ẩn" }] });
    const hOwner = (await co.orderDetail(db, u.owner, code)).history.find((x) => x.action === "c.order.pii_change_approved")!;
    expect(hOwner.detail).toMatchObject({ changes: [{ field: "receiver_phone", from: "0909123456", to: "0909000000" }] });
    const edited = (await co.orderDetail(db, u.owner, code)).history.find((x) => x.action === "c.order.edited")!;
    expect(edited.detail).toMatchObject({ reason: "Khách báo đổi số", pending: [{ field: "receiver_phone", from: "Đã ẩn", to: "Đã ẩn" }] }); // values only in c_pii_history
  });
});

describe("boxes, seals and incidents", () => {
  test("one box holds several orders; scanning it lists them; sealing needs measure + seal photo", async () => {
    const a = await checkedOrder();
    const b = await checkedOrder({ parcels: 1, items: [{ name: "Sách", qty: 4 }] });
    const { code, extCode } = await bx.createBox(db, u.kho01, { routeId });
    expect(code).toMatch(/^01-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
    expect(extCode).not.toContain("01-");
    expect(code.slice(3)).not.toMatch(/^\d+$/);
    await bx.addToBox(db, u.kho01, code, a.code, 2);
    await bx.addToBox(db, u.kho01, code, b.code, 1);
    await expect(bx.addToBox(db, u.kho01, code, b.code, 1)).rejects.toThrow(/chỉ thêm được 0/);
    const view = await bx.boxDetail(db, u.kho01, extCode);
    expect(view.totals).toEqual({ orders: 2, parcels: 3 });
    await expect(bx.sealBox(db, u.kho01, code, { sealNo: "S1", mediaId: "x" })).rejects.toThrow(/Cân và đo/);
    await bx.measureBox(db, u.kho01, code, { kg: 10, l: 60, w: 40, h: 40 });
    await expect(bx.sealBox(db, u.kho01, code, { sealNo: "S1", mediaId: "x" })).rejects.toThrow(/ảnh/);
    const m = await photo(u.kho01, `box:${code}`, "seal_departure");
    await bx.sealBox(db, u.kho01, code, { sealNo: "S1", mediaId: m });
    await expect(bx.addToBox(db, u.kho01, code, a.code, 1)).rejects.toThrow(/niêm phong/);
    await expect(bx.boxDetail(db, u.kho02, code)).rejects.toThrow(/Không tìm thấy/);
  });

  test("an incident needs the reporter's own photo and records the stage and current holder", async () => {
    const { code } = await orderAtAgency();
    await expect(md.reportIncident(db, u.kho01, { subject: `order:${code}`, type: "damaged", note: "Móp hộp", mediaId: "" })).rejects.toThrow(/ảnh/);
    const m = await photo(u.kho01, `order:${code}`, "incident");
    await expect(md.reportIncident(db, u.kho02, { subject: `order:${code}`, type: "damaged", note: "x", mediaId: m })).rejects.toThrow();
    const { id } = await md.reportIncident(db, u.kho01, { subject: `order:${code}`, type: "damaged", note: "Móp hộp", mediaId: m });
    const inc = (await co.orderDetail(db, u.ql01, code)).incidents.find((i) => i.id === id)!;
    expect(inc).toMatchObject({ stage: "received", holder: "Kho ĐL01", reporter: "Kho ĐL01" });
    await md.closeIncident(db, u.ql01, id, "Đã báo khách");
  });
});

describe("trip, blind shipping, COD and ledgers (full journey)", () => {
  test("from customer link to delivery with COD, with each ledger consistent", async () => {
    const a = await checkedOrder();
    const box = await sealedBox(a.code, 2);
    const ext = (await bx.boxDetail(db, u.kho01, box)).extCode;

    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    await expect(tr.createTrip(db, u.ql01, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id })).rejects.toThrow(/quyền/);
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, ext);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("in_trip");
    const manifest = await tr.tripManifest(db, u.xegom, trip);
    expect(manifest.groups).toEqual([{ agencyCode: "01", agencyName: "Đại lý 01 (demo)", boxes: 1, orders: 1, parcels: 2 }]);

    // Freight on billable weight: 50×40×30/5000 = 12 kg > 7 kg actual → 12 × 10 000 (sample rate).
    const led = (await lg.agencyLedger(db, u.ql01))[0];
    expect(led.balanceVnd).toBe(120000);

    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box}`], tripCode: trip });
    await expect(ho.receiveItem(db, u.doitac, hand.id, ext)).rejects.toThrow(/niêm phong/);
    await expect(ho.receiveItem(db, u.doitac, hand.id, box)).rejects.toThrow(/không thuộc/); // internal code is not accepted from the partner
    const arrival = await photo(u.doitac, `box:${box}`, "seal_arrival");
    await ho.receiveItem(db, u.doitac, hand.id, ext, { sealNo: "SEAL-001", mediaId: arrival });
    await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: false });
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("handed");

    // Blind shipping: nothing about the sender, the agency or internal box codes reaches the partner.
    const view = await pa.partnerTrip(db, u.doitac, trip);
    const hv = await ho.handoverView(db, u.doitac, hand.id);
    const blob = JSON.stringify([view, hv, await pa.partnerTrips(db, u.doitac)]);
    for (const secret of ["Nguyễn Văn Gửi", "0912000111", "Phố Huế", "Đại lý 01", "ĐL01", box]) expect(blob).not.toContain(secret);
    expect(blob).toContain("Trần Thị Nhận");
    expect(blob).toContain(ext);
    await expect(co.orderDetail(db, u.doitac, a.code)).rejects.toThrow(/quyền/);

    await expect(pa.deliver(db, u.doitac, a.code, { collectedVnd: 400000 })).rejects.toThrow(/lý do/);
    await pa.deliver(db, u.doitac, a.code, { collectedVnd: 500000 });
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("delivered");

    // COD hop by hop; no hop may move more than the previous one holds.
    await expect(lg.recordCod(db, u.owner, { orderCode: a.code, stage: "paid_to_agency", amountVnd: 1 })).rejects.toThrow(/Chỉ còn 0/);
    await lg.recordCod(db, u.owner, { orderCode: a.code, stage: "remitted_to_owner", amountVnd: 500000 });
    await expect(lg.recordCod(db, u.ql01, { orderCode: a.code, stage: "paid_to_agency", amountVnd: 500000 })).rejects.toThrow(/quyền/);
    await lg.recordCod(db, u.owner, { orderCode: a.code, stage: "paid_to_agency", amountVnd: 500000 });
    await expect(lg.recordCod(db, u.ql02, { orderCode: a.code, stage: "paid_to_customer", amountVnd: 500000 })).rejects.toThrow(/Không tìm thấy/);
    await lg.recordCod(db, u.ql01, { orderCode: a.code, stage: "paid_to_customer", amountVnd: 500000 });
    const book = (await lg.codBook(db, u.owner)).find((r) => r.code === a.code)!;
    expect(book).toMatchObject({ collected: 500000, atPartner: 0, atOwner: 0, atAgency: 0, paidToCustomer: 500000 });

    await lg.recordAgencyEntry(db, u.owner, { agencyId: u.ql01.agencyId!, kind: "payment", amountVnd: 120000, note: "CK" });
    expect((await lg.agencyLedger(db, u.ql01))[0].balanceVnd).toBe(0);
    const today = vnToday();
    const rep = await lg.periodReport(db, u.owner, today, today);
    expect(rep.find((r) => r.agencyCode === "01")).toMatchObject({ ordersDelivered: 1, freightVnd: 120000, paidVnd: 120000, codCollectedVnd: 500000, codPaidVnd: 500000 });
    expect(lg.reportCsv(rep, today, today)).toContain("Đại lý 01 (demo)");
  });

  test("a missing box at the partner handover is shown and opens an incident; the trip stays open", async () => {
    const a = await checkedOrder();
    const b1 = await sealedBox(a.code, 1);
    const b2 = await sealedBox(a.code, 1);
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${b1}`, `box:${b2}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, b1);
    await ho.receiveItem(db, u.xegom, load.id, b2);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b1}`, `box:${b2}`], tripCode: trip });
    const ext1 = (await bx.boxDetail(db, u.kho01, b1)).extCode;
    await ho.receiveItem(db, u.doitac, hand.id, ext1, { sealNo: "SEAL-001", mediaId: await photo(u.doitac, `box:${b1}`, "seal_arrival") });
    const r = await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: true });
    expect(r.missing).toBe(1); // the partner only learns how many
    expect((await tr.tripManifest(db, u.owner, trip)).status).toBe("loading");
    expect((await bx.boxDetail(db, u.ql01, b2)).incidents[0]).toMatchObject({ type: "missing" });
    // B3: the missing box is held and its order blocked (was "in_trip" before the hard block).
    expect((await bx.boxDetail(db, u.ql01, b2)).status).toBe("held");
    const d = await co.orderDetail(db, u.ql01, a.code);
    expect(d.status).toBe("blocked");
    expect(d.blockReason).toMatch(/Thiếu thùng/);
    await expect(co.resolveBlock(db, u.ql01, a.code, { mode: "approve", reason: "x" })).rejects.toThrow(/chủ hệ thống/);
    expect((await dash.notifications(db, u.ql01)).items.some((n) => n.kind === "box_held")).toBe(true);
    expect((await dash.notifications(db, u.owner)).items.some((n) => n.kind === "box_held")).toBe(true);
    await expect(bx.releaseHeldBox(db, u.ql01, b2, "tìm thấy")).rejects.toThrow(/quyền/);
    await expect(bx.releaseHeldBox(db, u.owner, b2, "")).rejects.toThrow(/lý do/);
    await bx.releaseHeldBox(db, u.owner, b2, "Tài xế tìm thấy thùng trên xe");
    expect((await bx.boxDetail(db, u.ql01, b2)).status).toBe("in_trip");
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("in_trip");
    const hand2 = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b2}`], tripCode: trip });
    const ext2 = (await bx.boxDetail(db, u.kho01, b2)).extCode;
    await ho.receiveItem(db, u.doitac, hand2.id, ext2, { sealNo: "SEAL-001", mediaId: await photo(u.doitac, `box:${b2}`, "seal_arrival") });
    await ho.confirmHandover(db, u.doitac, hand2.id, { allowMissing: false });
    await tr.closeTrip(db, u.owner, trip);
  });

  test("B3: a box missing at trip load is held, its order blocked, and the trip cannot close until resolved", async () => {
    const a = await checkedOrder();
    const b1 = await sealedBox(a.code, 1);
    const b2 = await sealedBox(a.code, 1);
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${b1}`, `box:${b2}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, b1);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: true });
    expect((await bx.boxDetail(db, u.ql01, b2)).status).toBe("held");
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("blocked");
    // Deliver b1 to the partner so the trip is "handed"; closing must still be refused.
    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b1}`], tripCode: trip });
    const ext1 = (await bx.boxDetail(db, u.kho01, b1)).extCode;
    await ho.receiveItem(db, u.doitac, hand.id, ext1, { sealNo: "SEAL-001", mediaId: await photo(u.doitac, `box:${b1}`, "seal_arrival") });
    await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: false });
    expect((await tr.tripManifest(db, u.owner, trip)).status).toBe("handed");
    await expect(tr.closeTrip(db, u.owner, trip)).rejects.toThrow(/thiếu/);
    // Resolving a held-box incident is owner-only and releases the box.
    const inc = (await bx.boxDetail(db, u.ql01, b2)).incidents.find((i) => i.type === "missing")!;
    await expect(md.closeIncident(db, u.ql01, inc.id, "Quản lý tự đóng")).rejects.toThrow(/chủ hệ thống/);
    await md.closeIncident(db, u.owner, inc.id, "Thùng vẫn ở kho, sẽ đi chuyến sau");
    expect((await bx.boxDetail(db, u.ql01, b2)).status).toBe("sealed");
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("boxed");
    await tr.closeTrip(db, u.owner, trip);
  });

  test("a different seal number on arrival opens a seal incident", async () => {
    const a = await checkedOrder();
    const box = await sealedBox(a.code, 2);
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, box);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box}`], tripCode: trip });
    const ext = (await bx.boxDetail(db, u.kho01, box)).extCode;
    await ho.receiveItem(db, u.doitac, hand.id, ext, { sealNo: "OTHER-999", mediaId: await photo(u.doitac, `box:${box}`, "seal_arrival") });
    expect((await bx.boxDetail(db, u.owner, box)).incidents.some((i) => i.type === "seal_mismatch")).toBe(true);
    // Security review 20/11/2026: the box is HELD, its order blocked, the trip cannot close until the owner decides.
    expect((await bx.boxDetail(db, u.owner, box)).status).toBe("held");
    const d = await co.orderDetail(db, u.ql01, a.code);
    expect(d.status).toBe("blocked");
    expect(d.blockReason).toMatch(/niêm phong lúc đến \(OTHER-999\)/);
    await expect(tr.closeTrip(db, u.owner, trip)).rejects.toThrow();
  });
});

describe("order cancel (B4, H1.4)", () => {
  test("manager cancels before boxing with a reason; cancelled order cannot go into a box; audit has the reason", async () => {
    const { code } = await checkedOrder();
    await expect(co.cancelOrder(db, u.ql01, code, "")).rejects.toThrow(/lý do/);
    await expect(co.cancelOrder(db, u.kho01, code, "x")).rejects.toThrow(/quyền/);
    await expect(co.cancelOrder(db, u.ql02, code, "x")).rejects.toThrow(/Không tìm thấy/);
    await co.cancelOrder(db, u.ql01, code, "Khách đổi ý, lấy lại hàng");
    const d = await co.orderDetail(db, u.ql01, code);
    expect(d.status).toBe("cancelled");
    expect(d.cancel).toMatchObject({ reason: "Khách đổi ý, lấy lại hàng" });
    expect(d.history.find((h) => h.action === "c.order.cancelled" && h.outcome === "success")?.detail).toMatchObject({ reason: "Khách đổi ý, lấy lại hàng", from: "checked" });
    const box = await bx.createBox(db, u.kho01, { routeId });
    await expect(bx.addToBox(db, u.kho01, box.code, code, 1)).rejects.toThrow(/đã hủy/);
    await expect(co.cancelOrder(db, u.ql01, code, "lần 2")).rejects.toThrow(/đã hủy|không hủy/);
  });

  test("manager cannot cancel once boxed; the owner can until the transit handover", async () => {
    const a = await checkedOrder();
    const box = await sealedBox(a.code, 2);
    await expect(co.cancelOrder(db, u.ql01, a.code, "x")).rejects.toThrow(/chủ hệ thống/);
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, box);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
    await co.cancelOrder(db, u.owner, a.code, "Người nhận từ chối trước khi giao trung chuyển");
    expect((await co.orderDetail(db, u.ql01, a.code)).status).toBe("cancelled");
    expect((await dash.notifications(db, u.ql01)).items.some((n) => n.kind === "cancelled")).toBe(true);

    const b = await checkedOrder();
    const box2 = await sealedBox(b.code, 2);
    const load2 = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box2}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load2.id, box2);
    await ho.confirmHandover(db, u.xegom, load2.id, { allowMissing: false });
    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box2}`], tripCode: trip });
    await ho.receiveItem(db, u.doitac, hand.id, (await bx.boxDetail(db, u.kho01, box2)).extCode, { sealNo: "SEAL-001", mediaId: await photo(u.doitac, `box:${box2}`, "seal_arrival") });
    await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: false });
    await expect(co.cancelOrder(db, u.owner, b.code, "quá muộn")).rejects.toThrow(/không hủy/);
  });

  test("cancelling removes the order from an open box", async () => {
    const a = await checkedOrder();
    const box = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box.code, a.code, 1);
    await co.cancelOrder(db, u.ql01, a.code, "Khách hủy");
    expect((await bx.boxDetail(db, u.kho01, box.code)).items).toEqual([]);
  });
});

describe("box codes (G2)", () => {
  test("internal box codes are random, unique and carry the agency prefix", async () => {
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await bx.createBox(db, u.kho01, { routeId })).code);
    const b2 = await bx.createBox(db, u.kho02, { routeId });
    expect(b2.code).toMatch(/^02-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^01-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
    // Not sequential: two consecutive boxes do not share a numeric counter.
    expect(codes.some((c) => /^01-\d{6}$/.test(c))).toBe(false);
  });
});

describe("agency isolation", () => {
  test("agency 02 cannot see or touch agency 01's orders, boxes or scans", async () => {
    const { code } = await checkedOrder();
    await expect(co.orderDetail(db, u.ql02, code)).rejects.toThrow(/Không tìm thấy/);
    expect((await co.listOrders(db, u.ql02)).map((o) => o.code)).not.toContain(code);
    expect((await co.listOrders(db, u.owner)).map((o) => o.code)).toContain(code);
    const box2 = await bx.createBox(db, u.kho02, { routeId });
    await expect(bx.addToBox(db, u.kho02, box2.code, code, 1)).rejects.toThrow(/Không tìm thấy/);
    await expect(dash.resolveScan(db, u.kho02, code)).rejects.toThrow(/không thuộc/);
    expect((await dash.resolveScan(db, u.kho01, `${code}-P1`)).href).toBe(`/ops/orders/${code}`);
    await expect(co.orderDetail(db, u.tx02, code)).rejects.toThrow(/Không tìm thấy/);
    expect((await lg.agencyLedger(db, u.ql02)).map((x) => x.agencyCode)).toEqual(["02"]);
  });
});
