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

// Owner rule 22/11/2026: a driver sees only what the job needs, and NOTHING about the customer: no name, phone,
// address, typed item names, free-text notes, receiving country, not even partly masked. This test reads every
// order screen a driver can reach and looks for any piece of what the customer typed.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const CUSTOMER = {
  senderName: "Nguyễn Văn Riêngtư", senderPhone: "0912777888", senderAddress: "77 Phố Bímật, Hà Nội",
  receiverName: "Trần Thị Kínđáo", receiverPhone: "0909555666", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "55 Đường Giấutên, Quận 1",
  item: "Áo dài thêu tên Riêngtư", note: "Gọi chị Kínđáo trước khi tới",
};

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

function leaks(value: unknown): string[] {
  const text = JSON.stringify(value);
  const pieces = [
    CUSTOMER.senderName, "Riêngtư", CUSTOMER.senderPhone, "777888", CUSTOMER.senderAddress, "Bímật",
    CUSTOMER.receiverName, "Kínđáo", CUSTOMER.receiverPhone, "555666", CUSTOMER.receiverAddress, "Giấutên",
    CUSTOMER.receiverProvince, CUSTOMER.item, CUSTOMER.note,
  ];
  return pieces.filter((p) => text.includes(p));
}

async function readyForPickup() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: CUSTOMER.senderPhone, routeId });
  await co.declare(db, token, {
    senderName: CUSTOMER.senderName, senderAddress: CUSTOMER.senderAddress,
    receiverName: CUSTOMER.receiverName, receiverPhone: CUSTOMER.receiverPhone, receiverProvince: CUSTOMER.receiverProvince, receiverAddress: CUSTOMER.receiverAddress,
    deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 1, weightKg: 3, items: [{ name: CUSTOMER.item, qty: 1 }], note: CUSTOMER.note,
    noProhibited: true, policyAccepted: true,
  });
  await md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: randomUUID(), owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 2000 });
  await co.quoteOrder(db, u.ql01, code, { feeVnd: 120000 });
  await co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 120000 });
  // A manager writes the customer's name into an incident note: free text must not reach the driver either.
  const pic = randomUUID();
  await md.recordMedia(db, u.ql01, { id: pic, owner: `order:${code}`, purpose: "incident", kind: "photo", fileName: "i.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  await md.reportIncident(db, u.ql01, { subject: `order:${code}`, type: "damaged", note: `Chị ${CUSTOMER.receiverName} báo hộp móp`, mediaId: pic });
  return { code, token };
}

describe("a driver sees nothing about the customer", () => {
  test("order list and order detail, before pickup", async () => {
    const { code } = await readyForPickup();
    const list = await co.listOrders(db, u.tx01, {});
    expect(list.some((o) => o.code === code)).toBe(true); // the driver does see the job
    expect(leaks(list)).toEqual([]);
    const d = await co.orderDetail(db, u.tx01, code);
    expect(leaks(d)).toEqual([]);
    expect(d.incidents.length).toBe(1); // the fact that there is an incident, not its text
    // The owner still sees everything (the rule is about drivers, not a loss of data).
    expect(leaks(await co.orderDetail(db, u.owner, code))).not.toEqual([]);
  });

  test("while carrying the parcels, and on the handover slip", async () => {
    const { code, token } = await readyForPickup();
    const v = (await co.customerView(db, token))!;
    await ho.pickup(db, u.tx01, code, v.pickupPayload!.split(":")[2], v.parcels);
    expect(leaks(await co.orderDetail(db, u.tx01, code))).toEqual([]);
    expect(leaks(await ho.parcelsHeldBy(db, u.tx01))).toEqual([]);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: v.parcels.map((p) => `parcel:${p}`) });
    expect(leaks(await ho.handoverView(db, u.tx01, id))).toEqual([]);
    expect(leaks(await dash.notifications(db, u.tx01, 50))).toEqual([]);
  });
});
