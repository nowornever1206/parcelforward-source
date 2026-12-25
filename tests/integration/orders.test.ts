// @vitest-environment node
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import type { StaffActor } from "@/server/audit";
import * as orders from "@/server/orders";
import { login, lookupOrder, customerToken, customerCodeFromToken, createStaff } from "@/server/auth";
import { saveTiers, saveSettings, validateTiers, dashboard, listCustomers } from "@/server/admin";
import { isValidOrderCode } from "@/lib/orderCode";

// These tests run against a real PostgreSQL (PGlite, in memory). No mocks: every rule is checked
// through the same service functions the screens call.

const ENV = {
  SEED_ADMIN_EMAIL: "admin@local.test",
  SEED_ADMIN_PASSWORD: "admin-test-password",
  SEED_STAFF_EMAIL: "staff@local.test",
  SEED_STAFF_PASSWORD: "staff-test-password",
};

let db: Db;
let admin: StaffActor;
let staff: StaffActor;
let categoryId: number;

const baseInput = (): orders.CreateOrderInput => ({
  countryCode: "US",
  parcels: [{ kg: 2.4, l: 30, w: 20, h: 15 }],
  items: [
    { name: "Áo thun", categoryId, qty: 3, declaredValueVnd: 900000 },
    { name: "Cà phê", categoryId, qty: 2, declaredValueVnd: 400000 },
  ],
  sender: { name: "Nguyễn Văn A", phone: "0912 345 678", email: "a@example.com", address: "1 Lê Lợi, Q1, TP.HCM" },
  recipient: { name: "Jane Doe", phone: "+1 212 555 0100", email: "jane@example.com", address: "123 Main St, New York", postal: "10001" },
  acceptedTerms: true,
});

async function version(code: string) {
  return (await orders.getOrderDetail(db, code))!.version;
}

async function addPackVideo(code: string) {
  await orders.recordMedia(db, staff, { id: `vid-${Math.random().toString(36).slice(2)}`, code, kind: "video", step: "pack", fileName: "pack.webm", mime: "video/webm", sizeBytes: 1234 });
}

// Takes an order from creation to "processed" through the real warehouse steps.
async function processOrder(code: string, measured = { kg: 2.4, l: 30, w: 20, h: 15 }) {
  await orders.receiveOrder(db, staff, code, await version(code), 1, "");
  await orders.startInspection(db, staff, code, await version(code));
  const d = (await orders.getOrderDetail(db, code))!;
  for (const it of d.items) await orders.setItemResult(db, staff, code, await version(code), it.id, "ok", null, "");
  await orders.saveMeasurements(db, staff, code, await version(code), d.parcels.map((p) => ({ id: p.id, ...measured })));
  await addPackVideo(code);
  return orders.finalizeProcessing(db, staff, code, await version(code));
}

beforeEach(async () => {
  db = await openDatabase(undefined, ENV);
  admin = (await login(db, ENV.SEED_ADMIN_EMAIL, ENV.SEED_ADMIN_PASSWORD)).user;
  staff = (await login(db, ENV.SEED_STAFF_EMAIL, ENV.SEED_STAFF_PASSWORD)).user;
  categoryId = (await orders.listCategories(db))[0].id;
});

describe("creating an order", () => {
  test("stores the order, a valid code and an estimate priced on the server", async () => {
    const { code, totalVnd } = await orders.createOrder(db, baseInput());
    expect(isValidOrderCode(code)).toBe(true);
    const d = (await orders.getOrderDetail(db, code))!;
    expect(d.stage).toBe("created");
    expect(d.label).toBe("created");
    expect(d.items).toHaveLength(2);
    // 2.4 kg actual vs 1.8 kg volumetric -> 2.5 kg billable, which falls in the sample tier 2.5-5 kg at
    // 470,000/kg -> 1,175,000 (above the sample minimum), plus the 120,000 packaging fee.
    expect(d.estimate?.billableKg).toBe(2.5);
    expect(totalVnd).toBe(1175000 + 120000);
    expect(d.sender.phone).toBe("0912 345 678");
  });

  test("rejects invalid input with readable reasons", async () => {
    const bad = { ...baseInput(), acceptedTerms: false, parcels: [{ kg: 0, l: 10, w: 10, h: 10 }] };
    await expect(orders.createOrder(db, bad)).rejects.toThrow(/điều khoản/);
  });

  test("refuses a destination without a rate (A-12)", async () => {
    await db.query("insert into countries (code, name_vi, name_en) values ('FR','Pháp','France')");
    await expect(orders.createOrder(db, { ...baseInput(), countryCode: "FR" })).rejects.toThrow(/chưa có bảng giá/);
  });
});

describe("customer lookup", () => {
  test("finds the order only with the sender's phone, in any format", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await expect(lookupOrder(db, code.toLowerCase(), "+84 912 345 678")).resolves.toEqual({ code });
    await expect(lookupOrder(db, code, "0900000000")).rejects.toThrow(/Không tìm thấy đơn khớp/);
  });

  test("locks a code after too many wrong attempts and uses one neutral message", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await saveSettings(db, admin, { lookup_max_failures: "3", lookup_lock_minutes: "15" });
    for (let i = 0; i < 3; i++) await expect(lookupOrder(db, code, `09000000${i}0`)).rejects.toThrow(/Không tìm thấy/);
    // Even the right phone is refused while the code is locked.
    await expect(lookupOrder(db, code, "0912345678")).rejects.toThrow(/thử sai quá nhiều/);
  });

  test("wrong codes with someone's phone do not lock that customer out of their own order", async () => {
    const mine = await orders.createOrder(db, baseInput());
    const other = await orders.createOrder(db, { ...baseInput(), sender: { ...baseInput().sender, phone: "0987 654 321" } });
    await saveSettings(db, admin, { lookup_max_failures: "3", lookup_lock_minutes: "15" });
    for (let i = 0; i < 3; i++) await expect(lookupOrder(db, other.code, "0912345678")).rejects.toThrow();
    await expect(lookupOrder(db, mine.code, "0912345678")).resolves.toEqual({ code: mine.code });
  });

  test("the customer cookie is signed and bound to one order", async () => {
    const token = customerToken("ABCD-EFGH-J");
    expect(customerCodeFromToken(token)).toBe("ABCD-EFGH-J");
    expect(customerCodeFromToken(token.replace("ABCD", "ZZZZ"))).toBeNull();
    expect(customerCodeFromToken("garbage")).toBeNull();
  });
});

describe("warehouse flow", () => {
  test("receive -> inspect -> measure -> video -> finalize -> confirm -> pay -> dispatch -> complete", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    // Measured weight is heavier than declared, so the official price differs by more than the sample threshold.
    const fin = await processOrder(code, { kg: 4.2, l: 40, w: 30, h: 25 });
    expect(fin.needsConfirm).toBe(true);
    let d = (await orders.getOrderDetail(db, code))!;
    expect(d.stage).toBe("processed");
    expect(d.label).toBe("awaiting_confirmation");
    // 40 x 30 x 25 / 5000 = 6 kg volumetric, larger than the 4.2 kg actual weight
    expect(d.official?.billableKg).toBe(6);

    await orders.confirmQuote(db, code);
    d = (await orders.getOrderDetail(db, code))!;
    expect(d.label).toBe("price_final");

    // Dispatch is refused until every C-08 condition holds.
    await orders.setShipment(db, staff, code, await version(code), "DHL Express", "TRK-1");
    await expect(orders.dispatchOrder(db, staff, code, await version(code))).rejects.toThrow(/thanh toán đủ/);

    // Payments: a deposit, then the balance (several payments add up, D-04).
    const price = d.official!.totalVnd;
    await orders.recordPayment(db, admin, code, { amountVnd: 500000, method: "Chuyển khoản", reference: "CK1", kind: "payment", reason: "" });
    expect((await orders.getOrderDetail(db, code))!.paymentState).toBe("partial");
    await orders.recordPayment(db, admin, code, { amountVnd: price - 500000, method: "Tiền mặt tại kho", reference: "", kind: "payment", reason: "" });
    expect((await orders.getOrderDetail(db, code))!.label).toBe("paid");

    await orders.dispatchOrder(db, staff, code, await version(code));
    expect((await orders.getOrderDetail(db, code))!.stage).toBe("dispatched");
    await orders.completeOrder(db, admin, code);
    expect((await orders.getOrderDetail(db, code))!.label).toBe("completed");
  });

  test("a small price difference needs no customer confirmation (A-11)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    const fin = await processOrder(code);
    expect(fin.needsConfirm).toBe(false);
    expect((await orders.getOrderDetail(db, code))!.quoteState).toBe("not_required");
  });

  test("a missing item opens a blocking incident; only an admin can close it", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await orders.receiveOrder(db, staff, code, await version(code), 1, "");
    await orders.startInspection(db, staff, code, await version(code));
    const d = (await orders.getOrderDetail(db, code))!;
    await expect(orders.setItemResult(db, staff, code, await version(code), d.items[0].id, "missing", 1, "")).rejects.toThrow(/ghi chú/);
    await orders.setItemResult(db, staff, code, await version(code), d.items[0].id, "missing", 1, "Thiếu 2 áo");
    await orders.setItemResult(db, staff, code, await version(code), d.items[1].id, "ok", null, "");
    await orders.saveMeasurements(db, staff, code, await version(code), d.parcels.map((p) => ({ id: p.id, kg: 2, l: 30, w: 20, h: 15 })));
    await addPackVideo(code);
    await expect(orders.finalizeProcessing(db, staff, code, await version(code))).rejects.toThrow(/sự cố đang chặn/);

    const incident = (await orders.getOrderDetail(db, code))!.incidents[0];
    expect(incident.blocking).toBe(true);
    await expect(orders.closeIncident(db, staff, code, incident.id, "Khách xác nhận")).rejects.toThrow(/không có quyền/);
    await orders.closeIncident(db, admin, code, incident.id, "Khách xác nhận gửi phần còn lại");
    await expect(orders.finalizeProcessing(db, staff, code, await version(code))).resolves.toBeTruthy();
  });

  test("damaged goods are recorded but do not block (C-04)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await orders.receiveOrder(db, staff, code, await version(code), 1, "");
    await orders.startInspection(db, staff, code, await version(code));
    const d = (await orders.getOrderDetail(db, code))!;
    await orders.setItemResult(db, staff, code, await version(code), d.items[0].id, "damaged", null, "Móp hộp");
    await orders.setItemResult(db, staff, code, await version(code), d.items[1].id, "ok", null, "");
    await orders.saveMeasurements(db, staff, code, await version(code), d.parcels.map((p) => ({ id: p.id, kg: 2, l: 30, w: 20, h: 15 })));
    await addPackVideo(code);
    await expect(orders.finalizeProcessing(db, staff, code, await version(code))).resolves.toBeTruthy();
    expect((await orders.getOrderDetail(db, code))!.hasProblem).toBe(true);
  });

  test("finalizing needs at least one packing video (C-03)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await orders.receiveOrder(db, staff, code, await version(code), 1, "");
    await orders.startInspection(db, staff, code, await version(code));
    const d = (await orders.getOrderDetail(db, code))!;
    for (const it of d.items) await orders.setItemResult(db, staff, code, await version(code), it.id, "ok", null, "");
    await orders.saveMeasurements(db, staff, code, await version(code), d.parcels.map((p) => ({ id: p.id, kg: 2, l: 30, w: 20, h: 15 })));
    await expect(orders.finalizeProcessing(db, staff, code, await version(code))).rejects.toThrow(/video/);
  });

  test("a different parcel count needs a note and flags a non-blocking incident (C-09)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await expect(orders.receiveOrder(db, staff, code, await version(code), 2, "")).rejects.toThrow(/ghi chú/);
    await orders.receiveOrder(db, staff, code, await version(code), 2, "Khách gửi thêm 1 kiện");
    const d = (await orders.getOrderDetail(db, code))!;
    expect(d.incidents[0].type).toBe("parcel_count");
    expect(d.incidents[0].blocking).toBe(false);
  });

  test("a stale version is refused (C-11)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    const v = await version(code);
    await orders.receiveOrder(db, staff, code, v, 1, "");
    await expect(orders.startInspection(db, staff, code, v)).rejects.toThrow(/người khác cập nhật/);
  });

  test("the customer can reject; an admin reopens and the warehouse recalculates (B-04, C-10)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await processOrder(code, { kg: 4.2, l: 40, w: 30, h: 25 });
    await expect(orders.rejectQuote(db, code, "")).rejects.toThrow(/lý do/);
    await orders.rejectQuote(db, code, "Giá cao quá");
    expect((await orders.getOrderDetail(db, code))!.quoteState).toBe("rejected");
    await expect(orders.reopenProcessing(db, staff, code, "Đo lại")).rejects.toThrow(/không có quyền/);
    await orders.reopenProcessing(db, admin, code, "Đo lại");
    const d = (await orders.getOrderDetail(db, code))!;
    expect(d.stage).toBe("inspecting");
    expect(d.official).toBeNull();
  });
});

describe("permissions and records", () => {
  test("only admins record payments, cancel and manage staff", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await expect(orders.recordPayment(db, staff, code, { amountVnd: 1000, method: "Chuyển khoản", reference: "", kind: "payment", reason: "" })).rejects.toThrow(/không có quyền/);
    await expect(orders.cancelOrder(db, staff, code, "x")).rejects.toThrow(/không có quyền/);
    await expect(createStaff(db, staff, { email: "x@y.z", name: "X", role: "staff", password: "long-enough-pw" })).rejects.toThrow(/không có quyền/);
    await orders.cancelOrder(db, admin, code, "Khách yêu cầu");
    expect((await orders.getOrderDetail(db, code))!.label).toBe("cancelled");
  });

  test("audit log and payments cannot be edited or deleted, even directly in the database", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await orders.recordPayment(db, admin, code, { amountVnd: 1000, method: "Chuyển khoản", reference: "", kind: "payment", reason: "" });
    await expect(db.query("update audit_log set action = 'x'")).rejects.toThrow(/append-only/);
    await expect(db.query("delete from payments")).rejects.toThrow(/append-only/);
    // Corrections are new records (D-04).
    await orders.recordPayment(db, admin, code, { amountVnd: -1000, method: "Chuyển khoản", reference: "", kind: "adjustment", reason: "Ghi nhầm" });
    expect((await orders.getOrderDetail(db, code))!.paidVnd).toBe(0);
  });

  test("failed actions are logged too (N-03 c)", async () => {
    const { code } = await orders.createOrder(db, baseInput());
    await expect(orders.startInspection(db, staff, code, await version(code))).rejects.toThrow();
    const { rows } = await db.query<{ outcome: string }>("select outcome from audit_log where order_code = $1 and action = 'order.inspection_started'", [code]);
    expect(rows.map((r) => r.outcome)).toContain("failure");
  });

  test("wrong passwords and unknown accounts get the same message", async () => {
    await expect(login(db, ENV.SEED_ADMIN_EMAIL, "wrong-password")).rejects.toThrow(/không đúng/);
    await expect(login(db, "nobody@local.test", "whatever")).rejects.toThrow(/không đúng/);
  });
});

describe("configuration", () => {
  test("tiers must be contiguous and start at 0.5 kg", () => {
    expect(validateTiers([{ fromHalfKg: 1, toHalfKg: 4, perKgVnd: 100 }, { fromHalfKg: 5, toHalfKg: null, perKgVnd: 90 }])).toBeNull();
    expect(validateTiers([{ fromHalfKg: 1, toHalfKg: 4, perKgVnd: 100 }, { fromHalfKg: 6, toHalfKg: null, perKgVnd: 90 }])).toMatch(/liền nhau/);
    expect(validateTiers([{ fromHalfKg: 2, toHalfKg: null, perKgVnd: 100 }])).toMatch(/0,5 kg/);
  });

  test("new rates apply to new orders but not to an existing estimate (A-13)", async () => {
    const { code, totalVnd } = await orders.createOrder(db, baseInput());
    await saveTiers(db, admin, "US", [{ fromHalfKg: 1, toHalfKg: null, perKgVnd: 1000000 }]);
    expect((await orders.getOrderDetail(db, code))!.estimate!.totalVnd).toBe(totalVnd);
    const second = await orders.createOrder(db, baseInput());
    expect(second.totalVnd).toBe(2.5 * 1000000 + 120000);
  });

  test("dashboard and customer list read real data", async () => {
    await orders.createOrder(db, baseInput());
    await orders.createOrder(db, baseInput());
    const dash = await dashboard(db);
    expect(dash.total).toBe(2);
    const customers = await listCustomers(db);
    expect(customers).toHaveLength(1);
    expect(customers[0].orders).toBe(2);
  });
});
