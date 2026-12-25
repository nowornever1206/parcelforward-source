// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as md from "@/server/c/media";
import * as ho from "@/server/c/handover";
import * as dash from "@/server/c/dashboard";
import { LINK_VERIFY_MAX_FAILS, verifyLinkDevice } from "@/server/c/linkDevice";

// Audit 21/11/2026 (critical): agency staff create the order and send the customer link, so they keep it.
// Once the customer has declared, the link must not show the customer's details or act for the customer on
// any browser other than the customer's own. These tests call the services the way the web entry points do:
// `device` is the browser's cookie value, null when it has none (the staff member's browser).

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const input = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909 123 456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 1, weightKg: 2, items: [{ name: "Áo", qty: 1 }],
  noProhibited: true, policyAccepted: true, ...over,
});

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

async function draft() {
  return co.createDraft(db, u.kho01, { senderPhone: "0912000111", routeId });
}
async function quoted(code: string) {
  await md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 2000 });
  await co.quoteOrder(db, u.kho01, code, { feeVnd: 120000 });
}

describe("customer link after the declaration", () => {
  test("before the first declaration anyone with the link can open and declare", async () => {
    const { token } = await draft();
    const v = (await co.customerView(db, token, undefined, null))!;
    expect(v.needsDevice).toBe(false);
    expect(v.editable).toBe(true);
  });

  test("the staff member's browser sees progress only and cannot act; the customer's browser has everything", async () => {
    const { code, token } = await draft();
    const r = await co.declare(db, token, input(), { device: null });
    expect(r.deviceSecret).toBeTruthy();
    const customer = r.deviceSecret!;
    await quoted(code);

    const staffView = (await co.customerView(db, token, undefined, null))!;
    expect(staffView.needsDevice).toBe(true);
    expect(staffView.declared).toBeNull();
    expect(staffView.pickupPayload).toBeNull();
    expect(staffView.editable).toBe(false);
    expect(JSON.stringify(staffView)).not.toContain("Trần Thị Nhận");
    expect(JSON.stringify(staffView)).not.toContain("0909");
    expect(staffView.quote?.feeVnd).toBe(120000); // the price is not personal

    await expect(co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 120000 }, null)).rejects.toThrow(/máy bạn đã dùng để khai/);
    await expect(co.declare(db, token, input({ receiverAddress: "1 Địa Chỉ Khác" }), { device: null })).rejects.toThrow(/máy bạn đã dùng để khai/);
    await expect(co.declare(db, token, input(), { device: "doan-bua" })).rejects.toThrow(/máy bạn đã dùng để khai/);

    const own = (await co.customerView(db, token, undefined, customer))!;
    expect(own.needsDevice).toBe(false);
    expect(own.declared?.receiverName).toBe("Trần Thị Nhận");
    await co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 120000 }, customer);
    expect((await co.customerView(db, token, undefined, customer))!.pickupPayload).toMatch(/^PK:/);
    // After pickup the receiver can still be corrected, but only from the customer's browser.
    const pin = (await co.customerView(db, token, undefined, customer))!.pickupPayload!.split(":")[2];
    await ho.pickup(db, u.tx01, code, pin, own.parcels);
    await expect(co.declare(db, token, input({ receiverAddress: "1 Địa Chỉ Kẻ Gian" }), { device: null })).rejects.toThrow();
    await co.declare(db, token, input({ receiverAddress: "56 Lê Lợi, Quận 1" }), { device: customer });
  });

  test("declaring from a signed-in staff browser (at the counter) does not make that browser trusted", async () => {
    const { token } = await draft();
    const r = await co.declare(db, token, input(), { device: null, isStaffDevice: true });
    expect(r.deviceSecret).toBeNull();
    expect((await co.customerView(db, token, undefined, null))!.needsDevice).toBe(true);
    const audit = (await db.query<{ detail: Record<string, unknown> }>("select detail from audit_log where action = 'c.order.declared' order by id desc limit 1")).rows[0];
    expect(audit.detail.staffDevice).toBe(true);
  });

  test("a manager who changed the receiver's phone cannot use it to open the customer's link", async () => {
    const { code, token } = await draft();
    const { deviceSecret } = await co.declare(db, token, input(), { device: null });
    const v = (await db.query<{ version: number }>("select version from c_orders where code = $1", [code])).rows[0].version;
    await co.editOrder(db, u.ql01, code, Number(v), { receiver_phone: "0911222333" }, "Khách báo đổi số");
    await expect(verifyLinkDevice(db, code, "0911222333")).rejects.toThrow(/quá nhiều lần/);
    expect((await co.customerView(db, token, undefined, deviceSecret!))!.needsDevice).toBe(false); // the customer's own browser still works
    // The owner editing does not close it, and a new link opens it again.
    await co.regenerateLink(db, u.owner, code);
    expect((await verifyLinkDevice(db, code, "0911222333")).secret).toBeTruthy();
  });

  test("another browser of the customer gets in with the receiver's phone; guesses are limited", async () => {
    const { code, token } = await draft();
    await co.declare(db, token, input(), { device: null });
    await expect(verifyLinkDevice(db, code, "0909000000")).rejects.toThrow(`Còn ${LINK_VERIFY_MAX_FAILS - 1} lần`);
    const { secret } = await verifyLinkDevice(db, code, "+84 909-123-456"); // same number, other spelling
    expect((await co.customerView(db, token, undefined, secret))!.declared?.receiverPhone).toBe("0909 123 456");

    for (let i = 0; i < LINK_VERIFY_MAX_FAILS; i++) await verifyLinkDevice(db, code, "0900000000").catch(() => undefined);
    await expect(verifyLinkDevice(db, code, "0909123456")).rejects.toThrow(/quá nhiều lần/);
    expect((await co.customerView(db, token, undefined, secret))!.needsDevice).toBe(false); // known browsers keep working

    // The owner issues a new link: old browsers and the counter start over.
    const { token: fresh } = await co.regenerateLink(db, u.owner, code);
    expect((await co.customerView(db, fresh, undefined, secret))!.needsDevice).toBe(true);
    expect((await verifyLinkDevice(db, code, "0909123456")).secret).toBeTruthy();
  });
});
