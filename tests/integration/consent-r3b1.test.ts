// @vitest-environment node
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";
import { POLICY_VERSION } from "@/lib/policy";

// C2 (plan 07): a declaration needs both the policy consent and the prohibited-goods commitment;
// the consent time and policy version are stored on the order and shown to the agency.

const PW = "demo-test-password-123";
let db: Db;
let ql01: StaffActor;
let routeId: number;

const input = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "receiver", codVnd: 0, parcels: 1, weightKg: 2, items: [{ name: "Áo", qty: 1 }],
  noProhibited: true, policyAccepted: true, ...over,
});

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  ql01 = (await login(db, "ql01@demo.test", PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("declaration consent", () => {
  test("refused without the policy consent or without the prohibited-goods commitment", async () => {
    const { code, token } = await co.createDraft(db, ql01, { senderPhone: "0912000111", routeId });
    await expect(co.declare(db, token, input({ policyAccepted: false }))).rejects.toThrow(/chính sách xử lý dữ liệu/);
    await expect(co.declare(db, token, input({ noProhibited: false }))).rejects.toThrow(/hàng cấm/);
    expect((await co.orderDetail(db, ql01, code)).consent).toBeNull();
  });

  test("stores consent time and policy version; shown on the order detail", async () => {
    const { code, token } = await co.createDraft(db, ql01, { senderPhone: "0912000111", routeId });
    const before = Date.now();
    await co.declare(db, token, input());
    const c = (await co.orderDetail(db, ql01, code)).consent!;
    expect(c.policyVersion).toBe(POLICY_VERSION);
    expect(new Date(c.at!).getTime()).toBeGreaterThanOrEqual(before - 5000);
  });
});
