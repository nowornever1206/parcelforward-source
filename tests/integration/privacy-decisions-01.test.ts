// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";
import * as lim from "@/server/c/limits";
import * as dash from "@/server/c/dashboard";
import * as pv from "@/server/c/privacy";
import * as legacy from "@/server/orders";
import { inspected, quoteAccepted } from "./flow-helpers";

// Unit 01 (owner decisions of 05/12/2026): the customer link lives as long as the order, partners see the
// receiver only while delivering, and an erase also clears the retired legacy `orders` table.

const PW = "demo-test-password-123";
const PHONE = "0912777888";
const SENDER = "Lê Văn Mộtkhông";
const RECEIVER = "Phạm Thị Nhậnmột";
const CLIENT = "test-client-01";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const input = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: SENDER, senderAddress: "77 Ngõ Một, Hà Nội",
  receiverName: RECEIVER, receiverPhone: "0988555444", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "9 Đường Một, Quận 3",
  deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 1, weightKg: 3, items: [{ name: "Sách", qty: 1 }],
  noProhibited: true, policyAccepted: true, ...over,
});

const photo = (actor: StaffActor, owner: string, purpose: md.Purpose) =>
  md.recordMedia(db, actor, { id: randomUUID(), owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 3 }).then((r) => r.id);

async function checking(phone = PHONE) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: phone, senderName: SENDER, routeId });
  await co.declare(db, token, input());
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  await ho.pickup(db, u.tx01, code, view.pickupPayload!.split(":")[2], view.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
  for (const p of view.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  await co.startCheck(db, u.kho01, code);
  return { code, token };
}

// Two orders handed to the partner on one trip: both "out for delivery".
async function handedToPartner() {
  const orders = [await checking(), await checking("0912000111")];
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
  const boxes: { code: string; ext: string }[] = [];
  for (const o of orders) {
    await inspected(db, u.kho01, o.code);
    await co.submitCheck(db, u.kho01, o.code, { parcels: 1, items: 1, weightKg: 3 });
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, o.code, 1);
    await bx.measureBox(db, u.kho01, box, { kg: 3, l: 30, w: 30, h: 30 });
    await bx.sealBox(db, u.kho01, box, { sealNo: `S-${box}`, mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
    boxes.push({ code: box, ext: (await bx.boxDetail(db, u.kho01, box)).extCode });
  }
  const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: boxes.map((b) => `box:${b.code}`), tripCode: trip });
  for (const b of boxes) await ho.receiveItem(db, u.xegom, load.id, b.ext);
  await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
  const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: boxes.map((b) => `box:${b.code}`), tripCode: trip });
  for (const b of boxes) await ho.receiveItem(db, u.doitac, hand.id, b.ext, { sealNo: `S-${b.code}`, mediaId: await photo(u.doitac, `box:${b.code}`, "seal_arrival") });
  await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: false });
  return { trip, orders };
}

beforeEach(async () => {
  process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "media-u01-"));
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("customer link lifetime", () => {
  test("an order still being checked keeps its link 30 days after creation", async () => {
    const { code, token } = await checking();
    await db.query("update c_orders set created_at = now() - interval '30 days', link_expires_at = now() - interval '23 days' where code = $1", [code]);
    expect(await co.orderCodeByToken(db, token)).toBe(code);
    expect(await lim.linkGate(db, token, CLIENT)).toEqual({ status: "ok", code });
    expect((await co.customerView(db, token))?.code).toBe(code);
  });

  test("a delivered order's link resolves to the track redirect, without counting a wrong guess", async () => {
    const { trip, orders: [o] } = await handedToPartner();
    expect(trip).toBeTruthy();
    await pa.deliver(db, u.doitac, o.code, { collectedVnd: 0 });
    expect(await co.orderCodeByToken(db, o.token)).toBeNull();
    expect(await co.customerView(db, o.token)).toBeNull();
    const gate = await lim.linkGate(db, o.token, CLIENT);
    expect(gate).toEqual({ status: "closed", code: o.code, cancelled: false });
    expect((await db.query("select 1 from c_attempts where key like 'link:%'")).rows).toHaveLength(0);
  });

  test("handed to Ellie with a tracking number closes the link; handed without one does not", async () => {
    const { code, token } = await checking();
    await db.query("update c_orders set status = 'handed' where code = $1", [code]);
    expect(await co.orderCodeByToken(db, token)).toBe(code);
    await db.query("update c_orders set ellie_tracking = 'EL123' where code = $1", [code]);
    expect((await lim.linkGate(db, token, CLIENT)).status).toBe("closed");
  });

  test("a draft never declared expires after c_link_days; a cancelled order refuses with 'Đơn đã hủy'", async () => {
    const fresh = await co.createDraft(db, u.ql01, { senderPhone: PHONE, routeId });
    expect(await co.orderCodeByToken(db, fresh.token)).toBe(fresh.code);
    await db.query("update c_orders set created_at = now() - interval '8 days', link_expires_at = now() - interval '1 day' where code = $1", [fresh.code]);
    expect(await co.orderCodeByToken(db, fresh.token)).toBeNull();
    expect(await lim.linkGate(db, fresh.token, CLIENT)).toEqual({ status: "closed", code: fresh.code, cancelled: false });

    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: PHONE, routeId });
    await co.declare(db, token, input());
    await co.cancelOrder(db, u.ql01, code, "Khách đổi ý");
    const gate = await lim.linkGate(db, token, CLIENT);
    expect(gate).toEqual({ status: "closed", code, cancelled: true });
    expect(lim.linkRefusal(gate).message).toMatch(/Đơn đã hủy/);
    await expect(co.declare(db, token, input())).rejects.toThrow(/hết hạn/);
  });

  test("an erased order's link is simply invalid (no code, no partial data)", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: PHONE, routeId });
    await co.declare(db, token, input());
    await co.cancelOrder(db, u.ql01, code, "Khách đổi ý");
    await pv.eraseSubject(db, u.owner, PHONE);
    expect(await lim.linkGate(db, token, CLIENT)).toEqual({ status: "invalid" });
    expect(await co.trackView(db, code)).toBeNull();
  });
});

describe("partner receiver window", () => {
  test("receiver details while out for delivery; null after delivery and after the trip closes", async () => {
    const { trip, orders: [a, b] } = await handedToPartner();
    const before = await pa.partnerTrip(db, u.doitac, trip);
    for (const s of before.shipments) expect(s.receiverName).toBe(RECEIVER);
    expect(before.shipments[0]).toMatchObject({ receiverPhone: "0988555444", address: "9 Đường Một, Quận 3", province: "TP. Hồ Chí Minh" });

    await pa.deliver(db, u.doitac, a.code, { collectedVnd: 0 });
    const afterDelivery = await pa.partnerTrip(db, u.doitac, trip);
    const da = afterDelivery.shipments.find((s) => s.ref === a.code)!;
    expect(da).toMatchObject({ status: "delivered", receiverName: null, receiverPhone: null, address: null, province: null });
    expect(da.boxes.length).toBe(1);
    expect(afterDelivery.shipments.find((s) => s.ref === b.code)!.receiverName).toBe(RECEIVER);

    await tr.closeTrip(db, u.owner, trip);
    const closed = await pa.partnerTrip(db, u.doitac, trip);
    expect(closed.shipments.find((s) => s.ref === b.code)).toMatchObject({ status: "handed", receiverName: null, receiverPhone: null, address: null });
    expect(JSON.stringify(closed)).not.toContain(RECEIVER);
  });
});

describe("erasure covers the legacy orders table", () => {
  const legacyInput = async (phone: string, name: string): Promise<legacy.CreateOrderInput> => ({
    countryCode: "US",
    parcels: [{ kg: 2, l: 30, w: 20, h: 15 }],
    items: [{ name: "Áo thun", categoryId: (await legacy.listCategories(db))[0].id, qty: 1, declaredValueVnd: 500000 }],
    sender: { name, phone, email: "a@example.com", address: "1 Lê Lợi, Q1" },
    recipient: { name: "Jane Legacy", phone: "+1 212 555 0100", email: "jane@example.com", address: "123 Main St", postal: "10001" },
    acceptedTerms: true,
  });

  test("name, phone, address and notes go in c_orders and orders; codes and money rows stay; other people untouched", async () => {
    const { code: cCode } = await co.createDraft(db, u.ql01, { senderPhone: PHONE, senderName: SENDER, routeId });
    await co.cancelOrder(db, u.ql01, cCode, "Khách đổi ý");
    const { code: oldCode } = await legacy.createOrder(db, await legacyInput("0912 777 888", SENDER));
    await db.query("update orders set receive_note = 'gọi Lê Văn Mộtkhông 0912777888' where code = $1", [oldCode]);
    const { code: otherCode } = await legacy.createOrder(db, await legacyInput("0912000111", "Người Khác"));
    const quotesBefore = (await db.query("select count(*)::int as c from quotes")).rows[0];

    const r = await pv.eraseSubject(db, u.owner, PHONE);
    expect(r.erased).toEqual([cCode]);
    expect(r.legacyErased).toEqual([oldCode]);

    for (const term of [SENDER, PHONE, "Jane Legacy"]) {
      expect((await legacy.listOrders(db, { search: term })).filter((o) => o.code !== otherCode)).toHaveLength(0);
    }
    expect(await legacy.listOrders(db, { search: SENDER })).toHaveLength(0);
    expect(await legacy.listOrders(db, { search: PHONE })).toHaveLength(0);
    expect(await co.listOrders(db, u.owner, { search: SENDER })).toHaveLength(0);
    expect(await co.listOrders(db, u.owner, { search: PHONE })).toHaveLength(0);
    const row = (await db.query<Record<string, unknown>>("select * from orders where code = $1", [oldCode])).rows[0];
    expect(row).toMatchObject({ code: oldCode, sender_name: pv.ERASED, recipient_address: pv.ERASED, receive_note: pv.ERASED });
    expect(JSON.stringify(row)).not.toMatch(/0912777888|Mộtkhông|Lê Lợi/);
    expect((await db.query("select count(*)::int as c from quotes")).rows[0]).toEqual(quotesBefore);
    expect((await legacy.getOrderDetail(db, otherCode))!.sender.name).toBe("Người Khác");
  });
});
