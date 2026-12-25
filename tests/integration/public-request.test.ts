// @vitest-environment node
import { beforeEach, expect, test } from "vitest";
import { openDatabase, withContext, type Db } from "@/server/db";
import { login } from "@/server/auth";
import * as co from "@/server/c/orders";

// Owner decision 12/12/2026: a customer starts an order on the public page (no account, no session).
const PW = "demo-test-password-123";
let db: Db, pub: Db, agencyId: number;
const HCM = { kind: "domestic" as const, province: "TP. Hồ Chí Minh" };

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  pub = withContext(db, { role: "none" }); // what a server action gets (getDb)
  const o = await co.publicRequestOptions(pub);
  expect(o).toMatchObject({ domestic: true, international: true });
  agencyId = Number((await db.query<{ id: number }>("select id from agencies where code = '01'")).rows[0].id);
  expect(o.agencies.map((a) => a.id)).toContain(agencyId);
});

test("a visitor creates a draft, declares on its link; the agency is told; only the manager sees it until assigned", async () => {
  const { code, token } = await co.createDraftPublic(pub, { senderPhone: "0912 345 678", senderName: "Khách Tự Tạo", agencyId, dest: HCM });
  const row = (await db.query<Record<string, unknown>>("select status, agency_id, created_by from c_orders where code = $1", [code])).rows[0];
  expect(row).toMatchObject({ status: "draft", agency_id: agencyId, created_by: null });
  const note = (await db.query<{ message: string }>("select message from c_notifications where agency_id = $1 and kind = 'new_request' and subject = $2", [agencyId, code])).rows;
  expect(note).toHaveLength(1);
  expect(note[0].message).not.toMatch(/0912|345/); // no phone number in a notification

  await co.declare(pub, token, {
    senderName: "Khách Tự Tạo", senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456",
    receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1", deliveryMode: "door", payer: "receiver", codVnd: 0,
    parcels: 1, weightKg: 2, items: [{ name: "Áo", qty: 1 }], noProhibited: true, policyAccepted: true,
  });
  expect((await db.query<{ status: string }>("select status from c_orders where code = $1", [code])).rows[0].status).toBe("declared");

  const who = async (email: string) => (await login(db, email, PW)).user;
  await expect(co.startCheck(db, await who("kho01@demo.test"), code)).rejects.toThrow(/Không tìm thấy/); // staff: not theirs
  await expect(co.startCheck(db, await who("ql02@demo.test"), code)).rejects.toThrow(/Không tìm thấy/); // another agency
  await expect(co.startCheck(db, await who("ql01@demo.test"), code)).rejects.not.toThrow(/Không tìm thấy/); // own manager reaches it
});

test("bad input is refused and writes no order", async () => {
  const count = async () => Number((await db.query<{ n: number }>("select count(*)::int as n from c_orders")).rows[0].n);
  const before = await count();
  await expect(co.createDraftPublic(pub, { senderPhone: "123", agencyId, dest: HCM })).rejects.toThrow(/Số điện thoại/);
  await expect(co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: { kind: "domestic", province: "Bình Dương" } })).rejects.toThrow(/tỉnh\/thành/); // merged into TP.HCM on 01/07/2025
  await expect(co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: { kind: "international", country: "ZZ" } })).rejects.toThrow(/nước nhận/);
  await expect(co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId: 999999, dest: HCM })).rejects.toThrow(/Đại lý/);
  await db.query("update agencies set active = false where id = $1", [agencyId]);
  await expect(co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: HCM })).rejects.toThrow(/Đại lý/);
  expect(await count()).toBe(before);
});

const routeOf = async (code: string) => (await db.query<{ code: string; receiver_province: string | null; dest_country: string | null }>(
  "select r.code, o.receiver_province, o.dest_country from c_orders o join routes r on r.id = o.route_id where o.code = $1", [code])).rows[0];
const base = {
  senderName: "Khách", senderAddress: "12 Phố Huế, Phường Hoàn Kiếm, Hà Nội", receiverName: "Nhận", deliveryMode: "door" as const, payer: "sender" as const,
  codVnd: 0, parcels: 1, weightKg: 2, items: [{ name: "Áo", qty: 1 }], noProhibited: true, policyAccepted: true,
};

// Owner decision 13/12/2026: the customer picks where the goods go; the route follows.
test("the route follows the destination: a province listed on a route wins, else the route serving every province", async () => {
  await db.query("insert into routes (code, name, divisor, rate_per_kg_vnd, kind, dest_provinces) values ('HN-DN', 'Hà Nội → Đà Nẵng', 6000, 5000, 'domestic', '{Đà Nẵng}')");
  const dn = await co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: { kind: "domestic", province: "Đà Nẵng" } });
  expect(await routeOf(dn.code)).toMatchObject({ code: "HN-DN", receiver_province: "Đà Nẵng" });
  const hcm = await co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: HCM });
  expect((await routeOf(hcm.code)).code).not.toBe("HN-DN");
  const us = await co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: { kind: "international", country: "us" } });
  expect(await routeOf(us.code)).toMatchObject({ code: "INTL-ELLIE", dest_country: "US" });
});

test("going back to step 2 moves a domestic draft to the international route; postcode and state are checked per country", async () => {
  const { code, token } = await co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: HCM });
  const intl = { ...base, routeKind: "international" as const, destCountry: "US", receiverPhone: "+1 408 555 0100", receiverAddress: "1 Infinite Loop", receiverCity: "Cupertino", receiverProvince: "CA", declaredValueUsd: 50 };
  await expect(co.declare(pub, token, { ...intl, receiverPostcode: "ABC12" })).rejects.toThrow(/Mã bưu chính chưa đúng mẫu/);
  await expect(co.declare(pub, token, { ...intl, receiverPostcode: "95014", receiverProvince: "XX" })).rejects.toThrow(/trong danh sách/);
  await co.declare(pub, token, { ...intl, receiverPostcode: "95014", senderPhone: "0987 654 321" });
  expect(await routeOf(code)).toMatchObject({ code: "INTL-ELLIE", dest_country: "US" });
  expect((await db.query<{ sender_phone_norm: string }>("select sender_phone_norm from c_orders where code = $1", [code])).rows[0].sender_phone_norm).toMatch(/987654321$/);
  // and back to domestic: the foreign fields are cleared
  await co.declare(pub, token, { ...base, routeKind: "domestic", receiverPhone: "0909123456", receiverProvince: "Huế", receiverAddress: "1 Lê Lợi, Phường Thuận Hóa" });
  expect(await routeOf(code)).toMatchObject({ receiver_province: "Huế", dest_country: null });
  expect((await routeOf(code)).code).not.toBe("INTL-ELLIE");
});

test("a domestic receiver province must be one of the 34 current provinces", async () => {
  const { token } = await co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: HCM });
  await expect(co.declare(pub, token, { ...base, receiverPhone: "0909123456", receiverProvince: "Bình Dương", receiverAddress: "1 Đại lộ" })).rejects.toThrow(/trong danh sách/);
});

test("each item keeps its unit (2 thùng táo is not 2 cái táo); an unknown unit is refused", async () => {
  const { code, token } = await co.createDraftPublic(pub, { senderPhone: "0912345678", agencyId, dest: HCM });
  const recv = { receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Phường Bến Thành" };
  await expect(co.declare(pub, token, { ...base, ...recv, items: [{ name: "Táo", qty: 2, unit: "tấn" }] })).rejects.toThrow(/Đơn vị/);
  await co.declare(pub, token, { ...base, ...recv, items: [{ name: "Táo", qty: 2, unit: "thùng" }, { name: "Áo", qty: 3 }] });
  const saved = (await db.query<{ declared_items_json: unknown }>("select declared_items_json from c_orders where code = $1", [code])).rows[0].declared_items_json;
  expect(saved).toEqual([{ name: "Táo", qty: 2, unit: "thùng" }, { name: "Áo", qty: 3, unit: "cái" }]);
});
