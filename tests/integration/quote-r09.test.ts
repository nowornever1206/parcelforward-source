// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as md from "@/server/c/media";
import * as dash from "@/server/c/dashboard";
import { custodyOf } from "@/server/c/core";
import * as as from "@/server/c/assign";
import * as lim from "@/server/c/limits";

// Plan 09 (sơ đồ khách B3–B7, NV xử lý đơn B2–B5, góp ý pháp lý): quote then customer confirms, drop-off at
// the counter, goods with special rules, terms version, inspection photo before the count is saved.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const input = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }],
  noProhibited: true, policyAccepted: true, ...over,
});

const customerPhoto = (code: string) =>
  md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "a.jpg", mime: "image/jpeg", sizeBytes: 100 });

async function declared(over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, input(over));
  return { code, token };
}

async function pin(token: string) {
  return (await co.customerView(db, token))!.pickupPayload?.split(":")[2] ?? "";
}

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("R1 quote → customer confirms", () => {
  test("customer sees an estimate and no pickup QR until the quote is accepted; the driver cannot take the goods before", async () => {
    const o = await declared();
    const v = (await co.customerView(db, o.token))!;
    expect(v.statusVi).toMatch(/chờ đại lý báo giá/);
    expect(v.estimateVnd).toBeGreaterThan(0);
    expect(v.quote).toBeNull();
    expect(v.showPickupQr).toBe(false);
    const realPin = (await db.query<{ pickup_code: string }>("select pickup_code from c_orders where code = $1", [o.code])).rows[0].pickup_code;
    await expect(ho.pickup(db, u.tx01, o.code, realPin, v.parcels)).rejects.toThrow(/chưa được báo giá/);

    await customerPhoto(o.code);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 150000, note: "Đã gồm phí đóng gói" });
    expect((await co.customerView(db, o.token))!.quote).toEqual({ feeVnd: 150000, note: "Đã gồm phí đóng gói", confirmed: false });
    await expect(ho.pickup(db, u.tx01, o.code, realPin, v.parcels)).rejects.toThrow(/chưa xác nhận báo giá/);

    await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 150000 });
    const after = (await co.customerView(db, o.token))!;
    expect(after.showPickupQr).toBe(true);
    expect(after.statusVi).toMatch(/chờ tài xế lấy hàng/);
    const d = await co.orderDetail(db, u.ql01, o.code);
    expect(d.feeVnd).toBe(150000);
    expect(d.quote).toMatchObject({ feeVnd: 150000, termsVersion: 1 });
    expect(d.quote!.confirmedAt).toBeTruthy();
    await ho.pickup(db, u.tx01, o.code, await pin(o.token), after.parcels);
    expect((await co.orderDetail(db, u.ql01, o.code)).status).toBe("picked_up");
  });

  test("quote needs the customer's declaration and at least one photo; amounts are checked", async () => {
    const { code } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await expect(co.quoteOrder(db, u.ql01, code, { feeVnd: 100000 })).rejects.toThrow(/chưa khai xong/);
    const o = await declared();
    await expect(co.quoteOrder(db, u.ql01, o.code, { feeVnd: 100000 })).rejects.toThrow(/chưa gửi ảnh/);
    await customerPhoto(o.code);
    await expect(co.quoteOrder(db, u.ql01, o.code, { feeVnd: -1 })).rejects.toThrow(/không âm/);
    await expect(co.quoteOrder(db, u.ql01, o.code, { feeVnd: 3_000_000_000 })).rejects.toThrow(/tối đa/);
    await expect(co.quoteOrder(db, u.ql02, o.code, { feeVnd: 100000 })).rejects.toThrow(/Không tìm thấy/); // other agency
    await expect(co.quoteOrder(db, u.tx01, o.code, { feeVnd: 100000 })).rejects.toThrow(/quyền/); // drivers do not quote
    await expect(co.quoteOrder(db, u.kho01, o.code, { feeVnd: 100000 })).rejects.toThrow(/Không tìm thấy/); // staff see only their own orders (G1)
    await as.assignOrder(db, u.ql01, o.code, u.kho01.id);
    await co.quoteOrder(db, u.kho01, o.code, { feeVnd: 100000 }); // the assigned staff member quotes (NV xử lý đơn)
  });

  test("confirm needs the terms and the price the customer saw; a new quote replaces an unconfirmed one", async () => {
    const o = await declared();
    await expect(co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 0 })).rejects.toThrow(/chưa có báo giá/);
    await customerPhoto(o.code);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 100000 });
    await expect(co.confirmQuote(db, o.token, { termsAccepted: false, feeVnd: 100000 })).rejects.toThrow(/điều khoản/);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 90000 });
    await expect(co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 100000 })).rejects.toThrow(/vừa đổi báo giá/);
    await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 90000 });
    expect((await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 90000 })).already).toBe(true); // double tap
    await expect(co.quoteOrder(db, u.ql01, o.code, { feeVnd: 80000 })).resolves.toBeTruthy(); // re-quote after confirm resets it
    expect((await co.customerView(db, o.token))!.showPickupQr).toBe(false);
  });

  test("customer changes the declaration after the quote: quote is voided and the agency is told", async () => {
    const o = await declared();
    await customerPhoto(o.code);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 100000 });
    await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 100000 });
    await co.declare(db, o.token, input()); // same content: nothing voided
    expect((await co.customerView(db, o.token))!.quote?.confirmed).toBe(true);
    await co.declare(db, o.token, input({ weightKg: 20 }));
    const v = (await co.customerView(db, o.token))!;
    expect(v.quote).toBeNull();
    expect(v.showPickupQr).toBe(false);
    const n = await db.query("select 1 from c_notifications where kind = 'quote_void' and subject = $1", [o.code]);
    expect(n.rows).toHaveLength(1);
  });
});

describe("R2 drop-off at the agency counter", () => {
  test("the customer brings the goods: counter staff take them with the customer's QR, the order is at the agency", async () => {
    const o = await declared({ sendMode: "dropoff" });
    await customerPhoto(o.code);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 80000 });
    await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 80000 });
    const v = (await co.customerView(db, o.token))!;
    expect(v.statusVi).toMatch(/mang hàng tới đại lý/);
    expect((await co.orderDetail(db, u.kho01, o.code)).canDropoff).toBe(true);
    await expect(ho.pickup(db, u.tx01, o.code, await pin(o.token), v.parcels)).rejects.toThrow(/tự mang hàng tới/);
    await lim.pickupWithLimit(db, u.kho01, o.code, await pin(o.token), v.parcels);
    const d = await co.orderDetail(db, u.ql01, o.code);
    expect(d.status).toBe("received");
    expect(d.pic).toBe("Kho ĐL01");
    expect((await custodyOf(db, `parcel:${v.parcels[0]}`))?.userId).toBe(u.kho01.id);
    const h = await db.query<{ kind: string }>("select kind from c_handovers where order_code = $1", [o.code]);
    expect(h.rows.map((r) => r.kind)).toEqual(["customer_agency"]);
  });

  test("a pickup order is not taken at the counter", async () => {
    const o = await declared();
    await customerPhoto(o.code);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 80000 });
    await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 80000 });
    const v = (await co.customerView(db, o.token))!;
    await expect(lim.pickupWithLimit(db, u.kho01, o.code, await pin(o.token), v.parcels)).rejects.toThrow(/tài xế tới lấy/);
  });
});

describe("R3 special goods", () => {
  test("customer ticks goods with rules; staff see them; unknown kinds are refused", async () => {
    const o = await declared({ specialGoods: ["liquid", "battery"] });
    expect((await co.orderDetail(db, u.ql01, o.code)).specialGoods).toEqual(["battery", "liquid"]);
    expect((await co.customerView(db, o.token))!.declared?.specialGoods).toEqual(["battery", "liquid"]);
    await expect(co.declare(db, o.token, input({ specialGoods: ["thuoc-no"] }))).rejects.toThrow(/không hợp lệ/);
  });
});

describe("R6 inspection photo", () => {
  test("the count cannot be saved before a photo of the opened goods; drivers cannot add that photo", async () => {
    const o = await declared({ sendMode: "dropoff" });
    await customerPhoto(o.code);
    await co.quoteOrder(db, u.ql01, o.code, { feeVnd: 80000 });
    await co.confirmQuote(db, o.token, { termsAccepted: true, feeVnd: 80000 });
    const v = (await co.customerView(db, o.token))!;
    await lim.pickupWithLimit(db, u.kho01, o.code, await pin(o.token), v.parcels);
    await co.startCheck(db, u.kho01, o.code);
    await expect(co.submitCheck(db, u.kho01, o.code, { parcels: 2, items: 2, weightKg: 6 })).rejects.toThrow(/Chụp ít nhất 1 ảnh/);
    await expect(md.recordMedia(db, u.tx01, { id: randomUUID(), owner: `order:${o.code}`, purpose: "inspect", kind: "photo", fileName: "k.jpg", mime: "image/jpeg", sizeBytes: 100 })).rejects.toThrow();
    await md.recordMedia(db, u.kho01, { id: randomUUID(), owner: `order:${o.code}`, purpose: "inspect", kind: "photo", fileName: "k.jpg", mime: "image/jpeg", sizeBytes: 100 });
    expect((await co.submitCheck(db, u.kho01, o.code, { parcels: 2, items: 2, weightKg: 6 })).blocked).toBe(false);
  });
});
