// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as dash from "@/server/c/dashboard";
import * as asg from "@/server/c/assign";
import { searchTarget } from "@/server/c/search";
import { HIDDEN_PII, HIDDEN_SHORT } from "@/server/c/pii";

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const SECRET_SENDER_NAME = "Nguyễn Văn Bí Mật";
const SECRET_SENDER_PHONE = "0912888777";
const SECRET_SENDER_ADDR = "99 Ngõ Tuyệt Mật, Ba Đình";
const SECRET_RECEIVER_NAME = "Trần Thị Ẩn Danh";
const SECRET_RECEIVER_PHONE = "0909666555";
const SECRET_RECEIVER_ADDR = "88 Đường Kín, Quận 1";

async function addPhoto(actor: Parameters<typeof md.recordMedia>[1], owner: string, purpose: md.Purpose) {
  const id = randomUUID();
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: `${purpose}.jpg`, mime: "image/jpeg", sizeBytes: 50_000 });
  return id;
}

async function createQuotedOrder() {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: SECRET_SENDER_PHONE, senderName: SECRET_SENDER_NAME, routeId });
  await co.declare(db, token, {
    senderName: SECRET_SENDER_NAME,
    senderAddress: SECRET_SENDER_ADDR,
    receiverName: SECRET_RECEIVER_NAME,
    receiverPhone: SECRET_RECEIVER_PHONE,
    receiverProvince: "TP. Hồ Chí Minh",
    receiverAddress: SECRET_RECEIVER_ADDR,
    deliveryMode: "door",
    payer: "receiver",
    codVnd: 100000,
    parcels: 1,
    weightKg: 3,
    items: [{ name: "Quần áo", qty: 2 }],
    note: "Ghi chú riêng tư 0912888777",
    noProhibited: true,
    policyAccepted: true,
  });
  await addPhoto({ type: "customer", orderCode: code, method: "link" }, `order:${code}`, "declare");
  await co.quoteOrder(db, u.ql01, code, { feeVnd: 120000 });
  await co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 120000 });
  return { code, token };
}

describe("Owner-only customer PII & Red-Team security controls", () => {
  beforeEach(async () => {
    db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
    for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "kho02", "xegom", "doitac"]) {
      u[e] = (await login(db, `${e}@demo.test`, PW)).user;
    }
    routeId = (await dash.listRoutes(db)).find((r) => !r.international)!.id;
  });

  afterEach(async () => {
    await db.close();
  });

  test("only system owner sees plaintext customer PII; manager, staff and driver get masked fields and cannot search by phone/name", async () => {
    const { code, token } = await createQuotedOrder();
    await asg.assignOrder(db, u.ql01, code, u.kho01.id);

    // Owner sees full plaintext PII & can search by phone/name
    const ownerDetail = await co.orderDetail(db, u.owner, code);
    expect(ownerDetail.sender?.name).toBe(SECRET_SENDER_NAME);
    expect(ownerDetail.sender?.phone).toBe(SECRET_SENDER_PHONE);
    expect(ownerDetail.sender?.address).toBe(SECRET_SENDER_ADDR);
    expect(ownerDetail.receiver?.name).toBe(SECRET_RECEIVER_NAME);
    expect(ownerDetail.receiver?.phone).toBe(SECRET_RECEIVER_PHONE);
    expect(ownerDetail.receiver?.address).toBe(SECRET_RECEIVER_ADDR);
    expect(await searchTarget(db, u.owner, SECRET_SENDER_PHONE)).toBe(`/ops/orders/${code}`);
    expect(await searchTarget(db, u.owner, "Bí Mật")).toBe(`/ops/orders/${code}`);

    // Manager, staff and active pickup driver NEVER see plaintext PII
    for (const actor of [u.ql01, u.kho01, u.tx01]) {
      const d = await co.orderDetail(db, actor, code);
      // Unit 05 (invariant 9): a driver gets no customer fields at all, not even masked ones.
      if (actor.role === "driver") {
        expect(d).not.toHaveProperty("sender");
        expect(d).not.toHaveProperty("receiver");
        expect(JSON.stringify(d)).not.toContain(HIDDEN_PII);
      } else {
        expect(d.sender?.name).toBe(HIDDEN_PII);
        expect(d.sender?.phone).toBe(HIDDEN_SHORT);
        expect(d.sender?.address).toBe(HIDDEN_SHORT);
        expect(d.receiver?.name).toBe(HIDDEN_PII);
        expect(d.receiver?.phone).toBe(HIDDEN_SHORT);
        expect(d.receiver?.address).toBe(HIDDEN_SHORT);
      }
      expect(d.declared?.note).toBeNull();
      const json = JSON.stringify(d);
      for (const secret of [SECRET_SENDER_NAME, SECRET_SENDER_PHONE, SECRET_SENDER_ADDR, SECRET_RECEIVER_NAME, SECRET_RECEIVER_PHONE, SECRET_RECEIVER_ADDR]) {
        expect(json).not.toContain(secret);
      }

      // listOrders also hides PII and refuses phone/name search for non-owners
      const rows = await co.listOrders(db, actor);
      const row = rows.find((r) => r.code === code)!;
      expect(row).toBeDefined();
      if (actor.role === "driver") {
        expect(row).not.toHaveProperty("senderName");
        expect(row).not.toHaveProperty("senderPhone");
        expect(row).not.toHaveProperty("receiverName");
      } else {
        expect(row.senderName).toBe("");
        expect(row.senderPhone).toBe(HIDDEN_SHORT);
        expect(row.receiverName).toBe("");
      }
      expect(await co.listOrders(db, actor, { search: SECRET_SENDER_PHONE })).toHaveLength(0);
      expect(await co.listOrders(db, actor, { search: "Bí Mật" })).toHaveLength(0);
      // Searching by order code still works normally!
      expect(await searchTarget(db, actor, code)).toBe(`/ops/orders/${code}`);
    }

    // Regenerate link after customer declared is owner-only (prevents staff/manager reading PII via /k/[token])
    await expect(co.regenerateLink(db, u.kho01, code)).rejects.toThrow(/chủ hệ thống/);
    await expect(co.regenerateLink(db, u.ql01, code)).rejects.toThrow(/chủ hệ thống/);
    expect((await co.regenerateLink(db, u.owner, code)).token.length).toBeGreaterThan(10);

    // Pickup -> handover to warehouse -> driver immediately loses access to order!
    const view = (await co.customerView(db, token))!;
    // Token was rotated by owner above; fetch current order detail works for owner, create a fresh order for driver expiry check
    expect(view).toBeNull();
  });

  test("driver access expires after handover; seal mismatch stays held on confirmHandover and manager cannot release held box via closeIncident", async () => {
    const { code, token } = await createQuotedOrder();
    const view = (await co.customerView(db, token))!;
    const pin = view.pickupPayload!.split(":")[2];

    // Driver picks up & hands over to agency warehouse
    await ho.pickup(db, u.tx01, code, pin, view.parcels);
    expect((await co.orderDetail(db, u.tx01, code)).code).toBe(code);
    const { id: ho1 } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
    await ho.receiveItem(db, u.kho01, ho1, view.parcels[0]);
    await ho.confirmHandover(db, u.kho01, ho1, { allowMissing: false });

    // Driver loses access immediately after handover!
    await expect(co.orderDetail(db, u.tx01, code)).rejects.toThrow();
    expect((await co.listOrders(db, u.tx01)).some((r) => r.code === code)).toBe(false);

    // Blind check hides parcels, estimateVnd, declare photos, and declared history
    await co.startCheck(db, u.kho01, code);
    const blindDetail = await co.orderDetail(db, u.kho01, code);
    expect(blindDetail.blind).toBe(true);
    expect(blindDetail.parcels).toHaveLength(0);
    expect(blindDetail.estimateVnd).toBeNull();
    expect(blindDetail.media.some((m) => m.purpose === "declare")).toBe(false);

    await addPhoto(u.kho01, `order:${code}`, "inspect");
    await co.submitCheck(db, u.kho01, code, { parcels: 1, items: 2, weightKg: 3 });

    // Box, seal, trip -> partner receives with WRONG arrival seal
    const { code: boxCode, extCode } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, boxCode, code, 1);
    // Non-owner boxDetail hides receiver name
    const boxForMgr = await bx.boxDetail(db, u.ql01, boxCode);
    expect(boxForMgr.items[0].receiver).toBe("");
    const boxForOwner = await bx.boxDetail(db, u.owner, boxCode);
    expect(boxForOwner.items[0].receiver).toBe(SECRET_RECEIVER_NAME);

    await bx.measureBox(db, u.kho01, boxCode, { kg: 3, l: 20, w: 20, h: 20 });
    const sealId = await addPhoto(u.kho01, `box:${boxCode}`, "seal_departure");
    await bx.sealBox(db, u.kho01, boxCode, { sealNo: "SEAL-OK-1", mediaId: sealId });

    const { code: tripCode } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const { id: ho2 } = await ho.createHandover(db, u.ql01, { kind: "agency_trip", tripCode, subjects: [`box:${boxCode}`] });
    await ho.receiveItem(db, u.xegom, ho2, boxCode);
    await ho.confirmHandover(db, u.xegom, ho2, { allowMissing: false });

    // Cross-agency courier can view seal_departure photo but NOT box pack video!
    const packVideoId = randomUUID();
    await md.recordMedia(db, u.kho01, { id: packVideoId, owner: `box:${boxCode}`, purpose: "pack", kind: "video", fileName: "pack.webm", mime: "video/webm", sizeBytes: 500_000 });
    expect((await md.mediaForViewer(db, u.xegom, sealId)).id).toBe(sealId);
    await expect(md.mediaForViewer(db, u.xegom, packVideoId)).rejects.toThrow();

    const { id: ho3 } = await ho.createHandover(db, u.xegom, { kind: "trip_partner", tripCode, subjects: [`box:${boxCode}`] });
    const arrPhoto = await addPhoto(u.doitac, `box:${boxCode}`, "seal_arrival");
    await ho.receiveItem(db, u.doitac, ho3, extCode, { sealNo: "SEAL-WRONG-999", mediaId: arrPhoto });
    await ho.confirmHandover(db, u.doitac, ho3, { allowMissing: false });

    // HIGH #3 verified: confirmHandover MUST NOT overwrite 'held' back to 'handed'!
    const heldBox = await bx.boxDetail(db, u.owner, boxCode);
    expect(heldBox.status).toBe("held");
    await expect(tr.closeTrip(db, u.owner, tripCode)).rejects.toThrow(/Chỉ đóng chuyến|thùng bị giữ/);

    // HIGH #4 verified: agency manager CANNOT release a seal_mismatch/held box via closeIncident!
    const sealInc = heldBox.incidents.find((i) => i.type === "seal_mismatch")!;
    expect(sealInc).toBeDefined();
    await expect(md.closeIncident(db, u.ql01, sealInc.id, "Quản lý tự đóng")).rejects.toThrow(/chủ hệ thống/);

    // System owner CAN close it and release the box
    await md.closeIncident(db, u.owner, sealInc.id, "Chủ đã kiểm tra xác nhận nguyên trạng");
    expect((await bx.boxDetail(db, u.owner, boxCode)).status).toBe("in_trip");
  });
});
