// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import { inspected, quoteAccepted } from "./flow-helpers";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as asg from "@/server/c/assign";
import * as dash from "@/server/c/dashboard";
import * as st from "@/server/c/settings";

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const declareInput = (): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi",
  senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận",
  receiverPhone: "0909123456",
  receiverProvince: "TP. Hồ Chí Minh",
  receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door",
  payer: "receiver",
  codVnd: 0,
  parcels: 1,
  weightKg: 5,
  items: [{ name: "Áo khoác", qty: 1 }],
  noProhibited: true,
  policyAccepted: true,
});

async function seedUser(email: string) {
  return (await login(db, email, PW)).user;
}

async function createReceivedOrder() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput());
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  const pin = view.pickupPayload!.split(":")[2];
  await ho.pickup(db, u.tx01, code, pin, view.parcels);
  const { id } = await ho.createHandover(db, u.tx01, {
    kind: "driver_agency",
    subjects: view.parcels.map((p) => `parcel:${p}`),
  });
  for (const p of view.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  return code;
}

describe("Inter-agency order transfer & Scan-to-Own warehouse PIC", () => {
  beforeEach(async () => {
    db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
    u.owner = await seedUser("owner@demo.test");
    u.ql01 = await seedUser("ql01@demo.test");
    u.ql02 = await seedUser("ql02@demo.test");
    u.kho01 = await seedUser("kho01@demo.test");
    u.tx01 = await seedUser("tx01@demo.test");
    const ag01Id = u.ql01.agencyId!;
    await dash.createAccount(db, u.ql01, {
      email: "kho01b@demo.test",
      name: "Nhân viên Kho 01B",
      role: "staff",
      agencyId: ag01Id,
      password: PW,
    });
    u.kho01b = await seedUser("kho01b@demo.test");
    routeId = (await dash.listRoutes(db))[0].id;
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "1" }); // unit 09: owner turns it on
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.close();
  });

  test("transfers an unboxed order to another agency while preserving origin_agency_id and blocks boxed transfer", async () => {
    const code = await createReceivedOrder();
    const ag02Id = u.ql02.agencyId!;

    const transferred = await co.transferOrderAgency(db, u.ql01, code, {
      toAgencyId: ag02Id,
      reason: "Điểm 01 quá tải, chuyển tuyến sang điểm 02",
    });
    expect(transferred.fromAgencyCode).toBe("01");
    expect(transferred.toAgencyCode).toBe("02");
    expect(transferred.originAgencyCode).toBe("01");

    // Old agency manager loses access; new agency manager sees originAgency = 01 and agency = 02
    await expect(co.orderDetail(db, u.ql01, code)).rejects.toThrow();
    const detail = await co.orderDetail(db, u.ql02, code);
    expect(detail.originAgency.code).toBe("01");
    expect(detail.agency.code).toBe("02");
    expect(detail.history.some((h) => h.action === "c.order.transferred")).toBe(true);

    // Boxed order cannot be transferred until removed from box
    const { code: boxCode } = await bx.createBox(db, u.ql02, { routeId });
    await co.startCheck(db, u.ql02, code);
    await inspected(db, u.ql02, code);
    await co.submitCheck(db, u.ql02, code, { parcels: 1, items: 1, weightKg: 5 });
    await bx.addToBox(db, u.ql02, boxCode, code, 1);

    await expect(
      co.transferOrderAgency(db, u.ql02, code, {
        toAgencyId: u.ql01.agencyId!,
        reason: "Thử chuyển khi đã vào thùng",
      }),
    ).rejects.toThrow(/đóng.*thùng/);
  });

  test("staff claims warehouse PIC via Scan-to-Own on unassigned orders while respecting G1 explicit assignment", async () => {
    const code = await createReceivedOrder();

    // kho01b scans parcel/order code to take PIC ownership (Scan-to-Own)
    const claimed = await co.claimOrderPic(db, u.kho01b, `${code}-P1`);
    expect(claimed.orderCode).toBe(code);
    expect(claimed.toPic).toBe("Nhân viên Kho 01B");

    const detail = await co.orderDetail(db, u.kho01b, code);
    expect(detail.pic).toBe("Nhân viên Kho 01B");
    expect(detail.history.some((h) => h.action === "c.order.pic_claimed")).toBe(true);

    // Manager explicitly assigns the order to kho01 -> kho01b can no longer steal it (G1 enforced)
    await asg.assignOrder(db, u.ql01, code, u.kho01.id);
    await expect(co.claimOrderPic(db, u.kho01b, code)).rejects.toThrow();
  });
  test("off by the owner's setting: the order page does not offer it and the server refuses it", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_transfer_enabled: "0" });
    const code = await createReceivedOrder();
    expect((await co.orderDetail(db, u.ql01, code)).canTransfer).toBe(false);
    await expect(co.transferOrderAgency(db, u.ql01, code, { toAgencyId: u.ql02.agencyId!, reason: "thử" })).rejects.toThrow(/chưa được bật/);
  });
});
