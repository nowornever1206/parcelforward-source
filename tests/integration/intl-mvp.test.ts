// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as lim from "@/server/c/limits";
import * as dash from "@/server/c/dashboard";
import * as pv from "@/server/c/privacy";
import * as asg from "@/server/c/assign";
import { setClock } from "@/server/clock";
import * as ld from "@/server/c/ledger";
import { custodyChain } from "@/server/c/custody";
import { setOrderStatus } from "@/server/c/core";
import { ORDER_FLOW, ORDER_STATUSES, TERMINAL, canMove } from "@/lib/c/orderFlow";
import { inspected, quoteAccepted } from "./flow-helpers";

// Plan 11 MVP: an international order through Ellie, end to end through the same service functions as the
// screens: declare abroad → quote → counter drop-off → check → box → international trip (no partner account)
// → courier hands to Ellie with receipt photo + tracking numbers → the customer sees the tracking number.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let intlRoute: number, domRoute: number;

const intl = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "John Tran", receiverPhone: "+1 408 555 0100", receiverProvince: "CA", receiverAddress: "100 Main St",
  receiverCity: "San Jose", receiverPostcode: "95112", destCountry: "US", declaredValueUsd: 120,
  deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 1, weightKg: 4, items: [{ name: "Ao dai", qty: 2 }],
  sendMode: "dropoff", noProhibited: true, policyAccepted: true, ...over,
});

const photo = (actor: StaffActor, owner: string, purpose: md.Purpose) =>
  md.recordMedia(db, actor, { id: randomUUID(), owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 100 }).then((r) => r.id);

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  const routes = await dash.listRoutes(db);
  intlRoute = routes.find((r) => r.international)!.id;
  domRoute = routes.find((r) => !r.international)!.id;
});

async function boxedIntlOrder() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId: intlRoute });
  await co.declare(db, token, intl());
  await quoteAccepted(db, u.ql01, code, token, 850000);
  const v = (await co.customerView(db, token))!;
  await lim.pickupWithLimit(db, u.kho01, code, v.pickupPayload!.split(":")[2], v.parcels);
  await co.startCheck(db, u.kho01, code);
  await inspected(db, u.kho01, code);
  await co.submitCheck(db, u.kho01, code, { parcels: 1, items: 2, weightKg: 4 });
  const { code: box } = await bx.createBox(db, u.kho01, { routeId: intlRoute });
  await bx.addToBox(db, u.kho01, box, code, 1);
  await bx.measureBox(db, u.kho01, box, { kg: 4, l: 30, w: 30, h: 30 });
  await bx.sealBox(db, u.kho01, box, { sealNo: "S-INTL-1", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
  return { code, token, box };
}

async function loadedTrip(box: string) {
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId: intlRoute, driverId: u.xegom.id });
  const ext = (await bx.boxDetail(db, u.kho01, box)).extCode;
  const h = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
  await ho.receiveItem(db, u.xegom, h.id, ext);
  await ho.confirmHandover(db, u.xegom, h.id, { allowMissing: false });
  return trip;
}

describe("international declaration", () => {
  test("the customer gives country, foreign address and declared value; no domestic estimate, no COD", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId: intlRoute });
    await expect(co.declare(db, token, intl({ destCountry: "XX" }))).rejects.toThrow(/Chọn nước nhận/);
    await expect(co.declare(db, token, intl({ receiverPostcode: "" }))).rejects.toThrow(/mã bưu chính/);
    await expect(co.declare(db, token, intl({ declaredValueUsd: 0 }))).rejects.toThrow(/giá trị hàng/);
    await expect(co.declare(db, token, intl({ codVnd: 100000 }))).rejects.toThrow(/không có thu hộ/);
    await expect(co.declare(db, token, intl({ receiverPhone: "abc" }))).rejects.toThrow(/mã nước/);
    await co.declare(db, token, intl());
    const v = (await co.customerView(db, token))!;
    expect(v.international).toBe(true);
    expect(v.estimateVnd).toBeNull();
    expect(v.declared).toMatchObject({ destCountry: "US", receiverCity: "San Jose", receiverPostcode: "95112", declaredValueUsd: 120 });
    const d = await co.orderDetail(db, u.ql01, code);
    expect(d.intl).toMatchObject({ country: "US", countryVi: "Mỹ", declaredValueUsd: 120, ellieTracking: null });
  });

  test("a domestic order keeps the Vietnamese rules (VN phone, province) and ignores foreign fields", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId: domRoute });
    await expect(co.declare(db, token, intl())).rejects.toThrow(/Số điện thoại người nhận không hợp lệ/);
    await co.declare(db, token, intl({ receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", codVnd: 0 }));
    expect((await co.orderDetail(db, u.ql01, code)).intl).toBeNull();
  });
});

describe("hand over to Ellie", () => {
  test("full path: international trip without a partner, receipt photo, tracking numbers, customer sees them", async () => {
    const o = await boxedIntlOrder();
    const trip = await loadedTrip(o.box);
    await expect(tr.handToEllie(db, u.xegom, trip, { mediaId: "nope", trackings: { [o.code]: "ELL123456" } })).rejects.toThrow(/Chụp ảnh phiếu nhận/);
    await expect(md.recordMedia(db, u.kho01, { id: randomUUID(), owner: `box:${o.box}`, purpose: "ellie_receipt", kind: "photo", fileName: "r.jpg", mime: "image/jpeg", sizeBytes: 100 })).rejects.toThrow();
    const receipt = await photo(u.xegom, `box:${o.box}`, "ellie_receipt");
    await expect(tr.handToEllie(db, u.xegom, trip, { mediaId: receipt, trackings: {} })).rejects.toThrow(new RegExp(`mã vận đơn.*${o.code}`));
    await expect(tr.handToEllie(db, u.tx01, trip, { mediaId: receipt, trackings: { [o.code]: "ELL123456" } })).rejects.toThrow(/Không tìm thấy/); // not this trip's courier
    const r = await tr.handToEllie(db, u.xegom, trip, { mediaId: receipt, trackings: { [o.code]: " ell 123456 " } });
    expect(r).toEqual({ trip, orders: 1, boxes: 1 });

    // Unit 01: the order is finished, so the link closes and the customer reads status + tracking on /track.
    expect(await co.customerView(db, o.token)).toBeNull();
    const v = (await co.trackView(db, o.code))!;
    expect(v.status).toBe("handed");
    expect(v.statusVi).toMatch(/Đã giao hãng/);
    expect(v.ellieTracking).toBe("ELL123456");
    expect((await co.orderDetail(db, u.ql01, o.code)).intl).toMatchObject({ ellieTracking: "ELL123456", ellieReceiptMediaId: receipt });
    expect((await tr.tripManifest(db, u.owner, trip)).status).toBe("handed");
    await tr.closeTrip(db, u.owner, trip);
    await expect(tr.handToEllie(db, u.owner, trip, { mediaId: receipt, trackings: { [o.code]: "X1234" } })).rejects.toThrow();
  });

  test("not for domestic trips; not while a box is still waiting to be loaded; one tracking number per order", async () => {
    const { code: dtrip } = await tr.createTrip(db, u.owner, { routeId: domRoute, driverId: u.xegom.id, partnerId: u.doitac.id });
    await expect(tr.handToEllie(db, u.owner, dtrip, { mediaId: "x", trackings: {} })).rejects.toThrow(/Chỉ chuyến quốc tế/);
    await expect(tr.createTrip(db, u.owner, { routeId: domRoute, driverId: u.xegom.id })).rejects.toThrow(/đối tác trung chuyển/);

    const a = await boxedIntlOrder();
    const b = await boxedIntlOrder();
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId: intlRoute, driverId: u.xegom.id });
    const h = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${a.box}`, `box:${b.box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, h.id, (await bx.boxDetail(db, u.kho01, a.box)).extCode);
    // Before the loading handover is confirmed the boxes are not on the trip: no receipt photo, no hand-over.
    await expect(photo(u.xegom, `box:${a.box}`, "ellie_receipt")).rejects.toThrow();
    await expect(tr.handToEllie(db, u.xegom, trip, { mediaId: "x", trackings: { [a.code]: "E1111", [b.code]: "E2222" } })).rejects.toThrow(/chưa xác nhận/);
    await ho.receiveItem(db, u.xegom, h.id, (await bx.boxDetail(db, u.kho01, b.box)).extCode);
    await ho.confirmHandover(db, u.xegom, h.id, { allowMissing: false });
    const receipt = await photo(u.xegom, `box:${a.box}`, "ellie_receipt");
    await expect(tr.handToEllie(db, u.xegom, trip, { mediaId: receipt, trackings: { [a.code]: "E1111", [b.code]: "e1111" } })).rejects.toThrow(/bị nhập cho 2 đơn/);
    await tr.handToEllie(db, u.xegom, trip, { mediaId: receipt, trackings: { [a.code]: "E1111", [b.code]: "E2222" } });
    expect((await co.orderDetail(db, u.ql01, b.code)).intl?.ellieTracking).toBe("E2222");
  });
});

// Security review 20/11/2026.
describe("security review fixes", () => {
  test("the trip courier loads another agency's box without seeing customer names or goods photos", async () => {
    const o = await boxedIntlOrder();
    await loadedTrip(o.box);
    const asCourier = await bx.boxDetail(db, u.xegom, o.box);
    // Unit 05 (invariant 9): the courier's items carry no receiver/province field at all.
    expect(asCourier.items.map((i) => i.order)).toEqual([o.code]);
    for (const i of asCourier.items) { expect(i).not.toHaveProperty("receiver"); expect(i).not.toHaveProperty("province"); }
    expect((await bx.boxDetail(db, u.kho01, o.box)).items[0].receiver).toBe(""); // owner-only customer PII
    expect((await bx.boxDetail(db, u.owner, o.box)).items[0].receiver).toBe("John Tran"); // owner sees full receiver name
    const media = (await db.query<{ id: string; purpose: string }>("select id, purpose from c_media where owner in ($1, $2)", [`order:${o.code}`, `box:${o.box}`])).rows;
    const declarePhoto = media.find((m) => m.purpose === "declare")!.id;
    const sealPhoto = media.find((m) => m.purpose === "seal_departure")!.id;
    await expect(md.mediaForViewer(db, u.xegom, declarePhoto)).rejects.toThrow(/Không tìm thấy/);
    await expect(md.mediaForViewer(db, u.xegom, sealPhoto)).resolves.toMatchObject({ id: sealPhoto });
    await expect(md.mediaForViewer(db, u.kho01, declarePhoto)).resolves.toMatchObject({ id: declarePhoto });
  });

  test("an international order can be erased once handed to Ellie, foreign city and postcode included", async () => {
    const o = await boxedIntlOrder();
    const trip = await loadedTrip(o.box);
    expect((await pv.findSubject(db, u.owner, "0912000111"))[0].erasable).toBe(false);
    expect((await pv.exportSubject(db, u.owner, "0912000111")).orders[0].receiver).toMatchObject({ city: "San Jose", postcode: "95112" });
    const receipt = await photo(u.xegom, `box:${o.box}`, "ellie_receipt");
    await tr.handToEllie(db, u.xegom, trip, { mediaId: receipt, trackings: { [o.code]: "ELL777888" } });
    expect((await pv.findSubject(db, u.owner, "0912000111"))[0].erasable).toBe(true);
    const r = await pv.eraseSubject(db, u.owner, "0912000111");
    expect(r.erased).toEqual([o.code]);
    const row = (await db.query<Record<string, unknown>>("select receiver_name, receiver_phone, receiver_address, receiver_city, receiver_postcode, ellie_tracking from c_orders where code = $1", [o.code])).rows[0];
    expect(row).toEqual({ receiver_name: pv.ERASED, receiver_phone: pv.ERASED, receiver_address: pv.ERASED, receiver_city: pv.ERASED, receiver_postcode: pv.ERASED, ellie_tracking: "ELL777888" });
  });

  test("warehouse staff cannot run the check of an order assigned to a colleague", async () => {
    const agency = u.ql01.agencyId!;
    await dash.createAccount(db, u.ql01, { email: "kho01b@demo.test", name: "Kho 01 B", role: "staff", agencyId: agency, password: "mat-khau-kho-01b-dai" });
    const other = (await login(db, "kho01b@demo.test", "mat-khau-kho-01b-dai")).user;
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000222", routeId: domRoute });
    await co.declare(db, token, intl({ destCountry: undefined, receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh" }));
    await quoteAccepted(db, u.ql01, code, token, 50000);
    const v = (await co.customerView(db, token))!;
    await lim.pickupWithLimit(db, u.kho01, code, v.pickupPayload!.split(":")[2], v.parcels);
    await asg.assignOrder(db, u.ql01, code, u.kho01.id);
    await expect(co.startCheck(db, other, code)).rejects.toThrow(/Không tìm thấy/);
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    await expect(co.submitCheck(db, other, code, { parcels: 1, items: 2, weightKg: 4 })).rejects.toThrow(/Không tìm thấy/);
    await co.submitCheck(db, u.kho01, code, { parcels: 1, items: 2, weightKg: 4 });
  });

  test("the public order form: at most 20 new requests per address per hour", async () => {
    const t0 = new Date("2026-11-20T08:00:00Z");
    setClock(() => t0);
    try {
      for (let i = 0; i < lim.NEW_ORDERS_PER_HOUR; i++) await lim.newOrderGate(db, "203.0.113.9");
      await expect(lim.newOrderGate(db, "203.0.113.9")).rejects.toThrow(/quá nhiều yêu cầu.*60 phút/);
      await lim.newOrderGate(db, "198.51.100.4"); // another address is not affected
      setClock(() => new Date(t0.getTime() + 61 * 60_000));
      await lim.newOrderGate(db, "203.0.113.9"); // a new hour
    } finally { setClock(null); }
  });
});

// Second round of the 20/11/2026 review: double taps, reused tracking numbers, the chain of hands, status table.
describe("review round 2", () => {
  test("a money entry sent twice with the same press id is written once (ledgers cannot be edited)", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000333", routeId: domRoute });
    await co.declare(db, token, intl({ destCountry: undefined, receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh" }));
    const press = "press-0001-abcdef";
    const first = await co.recordCustomerPayment(db, u.ql01, code, { amountVnd: 150000, method: "Tiền mặt", note: "" }, press);
    const again = await co.recordCustomerPayment(db, u.ql01, code, { amountVnd: 150000, method: "Tiền mặt", note: "" }, press);
    expect([first.replayed, again.replayed]).toEqual([false, true]);
    await co.recordCustomerPayment(db, u.ql01, code, { amountVnd: 150000, method: "Tiền mặt", note: "" }, "press-0002-abcdef"); // a real second payment
    const rows = (await db.query<{ n: number }>("select count(*)::int as n from c_ledger_customer where order_code = $1", [code])).rows[0].n;
    expect(rows).toBe(2);

    const agency = u.ql01.agencyId!;
    await ld.recordAgencyEntry(db, u.owner, { agencyId: agency, kind: "payment", amountVnd: 500000, note: "" }, "press-agency-0001");
    await ld.recordAgencyEntry(db, u.owner, { agencyId: agency, kind: "payment", amountVnd: 500000, note: "" }, "press-agency-0001");
    expect((await db.query<{ n: number }>("select count(*)::int as n from c_ledger_agency where agency_id = $1 and kind = 'payment'", [agency])).rows[0].n).toBe(1);
  });

  test("an Ellie tracking number already used on an earlier trip is refused", async () => {
    const a = await boxedIntlOrder();
    const t1 = await loadedTrip(a.box);
    await tr.handToEllie(db, u.xegom, t1, { mediaId: await photo(u.xegom, `box:${a.box}`, "ellie_receipt"), trackings: { [a.code]: "ELL555000" } });
    const b = await boxedIntlOrder();
    const t2 = await loadedTrip(b.box);
    const receipt = await photo(u.xegom, `box:${b.box}`, "ellie_receipt");
    await expect(tr.handToEllie(db, u.xegom, t2, { mediaId: receipt, trackings: { [b.code]: "ell 555000" } })).rejects.toThrow(/ELL555000 đã dùng cho một đơn khác/);
    await tr.handToEllie(db, u.xegom, t2, { mediaId: receipt, trackings: { [b.code]: "ELL555001" } });
  });

  test("an order split over two boxes keeps its status while a driver who sees one box confirms it (audit 2026-12-06)", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId: intlRoute });
    await co.declare(db, token, intl({ parcels: 2, weightKg: 6 }));
    await quoteAccepted(db, u.ql01, code, token, 850000);
    const v = (await co.customerView(db, token))!;
    await lim.pickupWithLimit(db, u.kho01, code, v.pickupPayload!.split(":")[2], v.parcels);
    await co.startCheck(db, u.kho01, code);
    await inspected(db, u.kho01, code);
    await co.submitCheck(db, u.kho01, code, { parcels: 2, items: 2, weightKg: 6 });
    const boxes: string[] = [];
    for (const no of ["S-SPLIT-1", "S-SPLIT-2"]) {
      const { code: box } = await bx.createBox(db, u.kho01, { routeId: intlRoute });
      await bx.addToBox(db, u.kho01, box, code, 1);
      await bx.measureBox(db, u.kho01, box, { kg: 3, l: 30, w: 30, h: 30 });
      await bx.sealBox(db, u.kho01, box, { sealNo: no, mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
      boxes.push(box);
    }
    const status = async () => (await db.query<{ status: string }>("select status from c_orders where code = $1", [code])).rows[0].status;
    await loadedTrip(boxes[0]); // the courier sees only this box; the order must not fall back to "checked"
    expect(await status()).toBe("boxed");
    await loadedTrip(boxes[1]);
    expect(await status()).toBe("in_trip");
    // One tracking number belongs to one order whoever writes it (unique index, migration 029).
    const other = await boxedIntlOrder();
    await db.query("update c_orders set ellie_tracking = 'DUP-1' where code = $1", [code]);
    await expect(db.query("update c_orders set ellie_tracking = 'DUP-1' where code = $1", [other.code])).rejects.toThrow(/unique|duplicate/i);
  });

  test("a box that is no longer sealed when the driver confirms stays with the warehouse (audit 2026-12-06)", async () => {
    const a = await boxedIntlOrder();
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId: intlRoute, driverId: u.xegom.id });
    const ext = (await bx.boxDetail(db, u.kho01, a.box)).extCode;
    const h = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${a.box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, h.id, ext);
    await db.query("update c_boxes set status = 'open' where code = $1", [a.box]); // e.g. reopened while the slip waited
    await ho.confirmHandover(db, u.xegom, h.id, { allowMissing: false });
    const holder = (await db.query<{ holder_user_id: number | null }>("select holder_user_id from c_custody where subject = $1", [`box:${a.box}`])).rows[0]?.holder_user_id ?? null;
    expect(holder).not.toBe(u.xegom.id);
    expect((await db.query<{ status: string }>("select status from c_boxes where code = $1", [a.box])).rows[0].status).toBe("open");
  });

  test("a login whose password was reset while it was being checked leaves no session behind (audit 2026-12-06)", async () => {
    const racing = new Proxy(db, {
      get(t, k, r) {
        if (k !== "query") return Reflect.get(t, k, r);
        return async (sql: string, ...rest: unknown[]) => {
          if (/insert into sessions/.test(sql)) await t.query("update staff_users set password_hash = 'reset-by-owner' where email = 'tx01@demo.test'");
          return (t.query as (...a: unknown[]) => Promise<unknown>)(sql, ...rest);
        };
      },
    });
    await expect(login(racing, "tx01@demo.test", PW)).rejects.toThrow(/không đúng/);
    const n = (await db.query<{ n: number }>("select count(*)::int as n from sessions where user_id = $1", [u.tx01.id])).rows[0].n;
    expect(n).toBe(1); // only the one from beforeEach
  });

  test("the chain of hands is kept in order and cannot be edited afterwards", async () => {
    const o = await boxedIntlOrder();
    const trip = await loadedTrip(o.box);
    const chain = await custodyChain(db, u.ql01, o.code);
    expect(chain.map((m) => [m.subject.split(" ")[0], m.to])).toEqual([
      ["Kiện", "Khách"],              // declared: still with the customer
      ["Kiện", "Kho ĐL01"],           // counter drop-off
      ["Thùng", "Kho ĐL01"],          // box made
      ["Thùng", "Tài xế xe gom"],     // loaded onto the trip
    ].map(([k, who]) => [k, expect.stringContaining(String(who).split(" ")[0])]));
    expect(chain.at(-1)).toMatchObject({ tripCode: trip, reason: expect.stringMatching(/xe gom/) });
    await expect(db.query("update c_custody_moves set to_user_id = null")).rejects.toThrow();
    await expect(db.query("delete from c_custody_moves")).rejects.toThrow();
    const ql02 = (await login(db, "ql02@demo.test", PW)).user;
    await expect(custodyChain(db, ql02, o.code)).rejects.toThrow(/Không tìm thấy/); // other agency
  });

  test("status table: every status is reachable, finished orders never move, shortcuts are refused", async () => {
    const reachable = new Set(["draft"]);
    for (let i = 0; i < ORDER_STATUSES.length; i++) for (const s of [...reachable]) for (const t of ORDER_FLOW[s as keyof typeof ORDER_FLOW]) reachable.add(t);
    expect([...reachable].sort()).toEqual([...ORDER_STATUSES].sort());
    for (const t of TERMINAL) expect(ORDER_FLOW[t]).toEqual([]);
    expect(canMove("declared", "delivered")).toBe(false);
    expect(canMove("draft", "handed")).toBe(false);

    const { code } = await co.createDraft(db, u.ql01, { senderPhone: "0912000444", routeId: domRoute });
    await expect(setOrderStatus(db, code, "delivered")).rejects.toThrow(/từ "draft" sang "delivered"/);
    await co.cancelOrder(db, u.ql01, code, "Khách không gửi nữa");
    await expect(setOrderStatus(db, code, "declared")).rejects.toThrow(/từ "cancelled"/);
    expect((await co.orderDetail(db, u.ql01, code)).status).toBe("cancelled");
  });
});
