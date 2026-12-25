// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as bx from "@/server/c/boxes";
import * as dash from "@/server/c/dashboard";
import * as asg from "@/server/c/assign";
import { searchTarget } from "@/server/c/search";

// One search box (plan 04: H3.6): order, parcel, box (internal / external), sender phone, name;
// agency scoped and respecting the staff visibility rule (G1).

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "ql02", "kho02"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

afterEach(async () => {
  await db.close();
});

async function order(phone: string, senderName: string) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: phone, routeId });
  await co.declare(db, token, {
    senderName, senderAddress: "12 Phố Huế, Hà Nội", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh",
    receiverAddress: "34 Lê Lợi", deliveryMode: "door", payer: "receiver", codVnd: 0, parcels: 2, weightKg: 6, items: [{ name: "Áo", qty: 1 }], noProhibited: true, policyAccepted: true,
  });
  const parcels = (await co.customerView(db, token))!.parcels;
  return { code, parcels };
}

describe("H3.6: one search box", () => {
  test("order code, parcel code, box code (internal and external), phone and name each jump to the right page", async () => {
    const o = await order("0912345678", "Phạm Văn Tìm");
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    const ext = (await bx.boxDetail(db, u.ql01, box)).extCode;

    expect(await searchTarget(db, u.ql01, o.code.toLowerCase())).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.ql01, ` ${o.parcels[1]} `)).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.ql01, box)).toBe(`/ops/boxes/${box}`);
    expect(await searchTarget(db, u.ql01, ext)).toBe(`/ops/boxes/${box}`);
    // Owner-only PII search: only the system owner can search by customer phone or name.
    expect(await searchTarget(db, u.owner, "0912 345 678")).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.owner, "+84912345678")).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.owner, "văn tìm")).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.owner, o.code)).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.ql01, "0912 345 678")).toBe("/ops/orders");
    expect(await searchTarget(db, u.ql01, "văn tìm")).toBe("/ops/orders");

    // Several matches (owner): the filtered order list.
    await order("0912345679", "Phạm Văn Tìm");
    expect(await searchTarget(db, u.owner, "Văn Tìm")).toBe("/ops/orders"); // unit 03: term kept in the pf_q cookie, not the URL
  });

  test("another agency never jumps to the order or box, and gets nothing in the list", async () => {
    const o = await order("0912345678", "Phạm Văn Tìm");
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    const ext = (await bx.boxDetail(db, u.ql01, box)).extCode;
    for (const term of [o.code, o.parcels[0], box, ext, "0912345678", "Văn Tìm"]) {
      const url = await searchTarget(db, u.ql02, term);
      expect(url).toBe("/ops/orders");
    }
    expect(await co.listOrders(db, u.ql02, { search: "Văn Tìm" })).toHaveLength(0);
  });

  test("staff only find orders they may see (G1) and cannot search by customer phone", async () => {
    const o = await order("0912345678", "Phạm Văn Tìm");
    expect(await searchTarget(db, u.kho01, o.code)).toBe("/ops/orders");
    expect(await searchTarget(db, u.kho01, "0912345678")).toBe("/ops/orders");
    await asg.assignOrder(db, u.ql01, o.code, u.kho01.id);
    expect(await searchTarget(db, u.kho01, o.code)).toBe(`/ops/orders/${o.code}`);
    expect(await searchTarget(db, u.kho01, "0912345678")).toBe("/ops/orders");
  });

  test("empty search goes to the order list", async () => {
    expect(await searchTarget(db, u.ql01, "   ")).toBe("/ops/orders");
  });
});
