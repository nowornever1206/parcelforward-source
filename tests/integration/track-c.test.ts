// @vitest-environment node
import { beforeEach, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login, lookupOrder } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";

// Customer looks up a consolidation order without signing in: order code + sender phone (/track).

const PW = "demo-test-password-123";
let db: Db;
let ql: StaffActor;
let routeId: number;

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  ql = (await login(db, "ql01@demo.test", PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

test("code + sender phone finds a consolidation order; the view is read-only and hides internal data", async () => {
  const { code, token } = await co.createDraft(db, ql, { senderPhone: "0912 345 678", routeId });
  await co.declare(db, token, {
    senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456",
    receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi", deliveryMode: "door", payer: "sender", codVnd: 0,
    parcels: 2, weightKg: 4, items: [{ name: "Áo", qty: 2 }], noProhibited: true, policyAccepted: true,
  });
  await expect(lookupOrder(db, code.toLowerCase(), "+84912345678")).resolves.toEqual({ code });
  await expect(lookupOrder(db, code, "0900000000")).rejects.toThrow(/Không tìm thấy đơn khớp/);

  const v = (await co.trackView(db, code))!;
  expect(v.status).toBe("declared");
  expect(v.parcels).toEqual([`${code}-P1`, `${code}-P2`]);
  const json = JSON.stringify(v);
  for (const hidden of ["PK:", "pickupPayload", "Nguyễn Văn Gửi", "0909123456", "Lê Lợi", "declared\":{"]) expect(json).not.toContain(hidden);
});

test("wrong phone attempts lock the lookup; erased orders are not found", async () => {
  const { code } = await co.createDraft(db, ql, { senderPhone: "0912000111", routeId });
  for (let i = 0; i < 3; i++) await expect(lookupOrder(db, code, `09000000${i}0`)).rejects.toThrow(/Không tìm thấy/);
  await db.query("update c_orders set erased_at = now() where code = $1", [code]);
  expect(await co.trackView(db, code)).toBeNull();
});
