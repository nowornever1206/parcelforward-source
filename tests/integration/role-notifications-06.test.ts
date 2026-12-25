// @vitest-environment node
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
import * as asg from "@/server/c/assign";
import * as dash from "@/server/c/dashboard";
import { inspected, quoteAccepted } from "./flow-helpers";

// Unit 06: drivers hear about ready pickups, staff about assignment and releases; the partner is told what a
// held box means; the order list names each quote step.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const C = {
  senderName: "Lê Thị Bảomật", senderPhone: "0912333444", senderAddress: "9 Ngõ Kínđáo, Hà Nội",
  receiverName: "Phạm Văn Ẩndanh", receiverPhone: "0909888777", receiverProvince: "Đà Nẵng", receiverAddress: "21 Đường Riêngtư",
};
const declareInput = (sendMode: "pickup" | "dropoff"): co.DeclareInput => ({
  ...C, deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 2, weightKg: 4, items: [{ name: "Ấm trà", qty: 1 }], sendMode,
  noProhibited: true, policyAccepted: true,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-8006-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

// Order created by `creator` (kho01 by default), declared, optionally quoted and accepted.
async function declared(opts: { creator?: StaffActor; sendMode?: "pickup" | "dropoff"; quote?: "none" | "quoted" | "accepted" } = {}) {
  const { code, token } = await co.createDraft(db, opts.creator ?? u.kho01, { senderPhone: C.senderPhone, routeId });
  await co.declare(db, token, declareInput(opts.sendMode ?? "pickup"));
  const q = opts.quote ?? "accepted";
  if (q === "accepted") await quoteAccepted(db, u.ql01, code, token);
  if (q === "quoted") {
    await md.recordMedia(db, { type: "customer", orderCode: code, method: "link" }, { id: `00000000-0000-4000-8106-${String(++mediaSeq).padStart(12, "0")}`, owner: `order:${code}`, purpose: "declare", kind: "photo", fileName: "g.jpg", mime: "image/jpeg", sizeBytes: 2000 });
    await co.quoteOrder(db, u.ql01, code, { feeVnd: 120000 });
  }
  const v = (await co.customerView(db, token))!;
  return { code, pin: v.pickupPayload?.split(":")[2] ?? "", parcels: v.parcels };
}

const rows = async (kind: string, subject: string) =>
  (await db.query<{ user_id: number | null; message: string }>("select user_id, message from c_notifications where kind = $1 and subject = $2 order by user_id", [kind, subject])).rows
    .map((r) => ({ userId: r.user_id === null ? null : Number(r.user_id), message: r.message }));
const ids = async (kind: string, subject: string) => (await rows(kind, subject)).map((r) => r.userId);

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "tx02", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("drivers hear about ready pickups", () => {
  test("pickup quote accepted: every driver of the agency, nothing about the customer; drop-off: nobody", async () => {
    const o = await declared();
    expect(await ids("pickup_ready", o.code)).toEqual([u.tx01.id]);
    const items = (await dash.notifications(db, u.tx01)).items.filter((i) => i.kind === "pickup_ready");
    expect(items.map((i) => i.subject)).toEqual([o.code]);
    expect(items[0].message).toContain("2 kiện");
    const text = JSON.stringify(items);
    for (const p of ["Bảomật", "333444", "Kínđáo", "Ẩndanh", "888777", "Riêngtư", "Đà Nẵng"]) expect(text).not.toContain(p);
    for (const other of [u.tx02, u.xegom, u.kho01]) {
      expect((await dash.notifications(db, other)).items.some((i) => i.kind === "pickup_ready")).toBe(false);
    }
    const drop = await declared({ sendMode: "dropoff" });
    expect(await ids("pickup_ready", drop.code)).toEqual([]);
  });
});

describe("staff hear about their orders", () => {
  test("assign: the assignee and the creator are told, the manager who acted is not", async () => {
    await dash.createAccount(db, u.owner, { email: "kho01b@demo.test", name: "Kho ĐL01 B", role: "staff", agencyId: u.ql01.agencyId!, password: PW });
    const b = (await login(db, "kho01b@demo.test", PW)).user;
    const o = await declared();
    await asg.assignOrder(db, u.ql01, o.code, b.id);
    const r = await rows("assigned", o.code);
    expect(r.map((x) => x.userId).sort()).toEqual([u.kho01.id, b.id].sort());
    expect(r.find((x) => x.userId === u.kho01.id)!.message).toContain("Kho ĐL01 B");
    expect((await dash.notifications(db, u.kho01)).items.some((i) => i.kind === "assigned" && i.subject === o.code)).toBe(true);

    // Manager creates and assigns: not told about their own act.
    const m = await declared({ creator: u.ql01 });
    await asg.assignOrder(db, u.ql01, m.code, b.id);
    expect(await ids("assigned", m.code)).toEqual([b.id]);
  });

  test("release of a block: creator and assigned staff are told", async () => {
    await dash.createAccount(db, u.owner, { email: "kho01b@demo.test", name: "Kho ĐL01 B", role: "staff", agencyId: u.ql01.agencyId!, password: PW });
    const b = (await login(db, "kho01b@demo.test", PW)).user;
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    await ho.receiveItem(db, u.kho01, id, o.parcels[0]);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: true });
    expect((await co.orderDetail(db, u.ql01, o.code)).status).toBe("blocked");
    await asg.assignOrder(db, u.ql01, o.code, b.id);
    await co.resolveBlock(db, u.ql01, o.code, { mode: "approve", reason: "Khách gửi thiếu 1 kiện" });
    const r = await rows("released", o.code);
    expect(r.map((x) => x.userId).sort()).toEqual([u.kho01.id, b.id].sort());
    expect(r[0].message).toContain("Khách gửi thiếu 1 kiện");
  });
});

describe("a wrong seal holds the box and the partner is told so", () => {
  test("receiveItem says held; box row held; owner releases → packer and order people are told", async () => {
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const h1 = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    for (const p of o.parcels) await ho.receiveItem(db, u.kho01, h1.id, p);
    await ho.confirmHandover(db, u.kho01, h1.id, { allowMissing: false });
    await co.startCheck(db, u.kho01, o.code);
    await inspected(db, u.kho01, o.code);
    await co.submitCheck(db, u.kho01, o.code, { parcels: o.parcels.length, items: 1, weightKg: 4 });
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, o.code, o.parcels.length);
    await bx.measureBox(db, u.kho01, box, { kg: 4, l: 30, w: 30, h: 30 });
    await bx.sealBox(db, u.kho01, box, { sealNo: "S-06", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
    await ho.receiveItem(db, u.xegom, load.id, box);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box}`], tripCode: trip });
    const ext = (await bx.boxDetail(db, u.kho01, box)).extCode;
    const arrival = { sealNo: "OTHER-6", mediaId: await photo(u.doitac, `box:${box}`, "seal_arrival") };
    expect((await ho.receiveItem(db, u.doitac, hand.id, ext, arrival)).held).toBe(true);
    expect((await ho.receiveItem(db, u.doitac, hand.id, ext, arrival)).held).toBe(true); // rescan: still held, no new incident
    expect((await pa.partnerTrip(db, u.doitac, trip)).boxes).toEqual([expect.objectContaining({ extCode: ext, held: true, received: false })]);

    await bx.releaseHeldBox(db, u.owner, box, "Đã kiểm hàng, đủ");
    expect(await ids("box_released", box)).toEqual([u.kho01.id]);
    expect(await ids("released", o.code)).toEqual([u.kho01.id]);
    expect((await dash.notifications(db, u.kho01)).items.some((i) => i.kind === "box_released" && i.message.includes("Đã kiểm hàng, đủ"))).toBe(true);
  });
});

describe("order list labels come from the server", () => {
  test("declared splits by quote step", async () => {
    const none = await declared({ quote: "none" });
    const quoted = await declared({ quote: "quoted" });
    const pickup = await declared();
    const drop = await declared({ sendMode: "dropoff" });
    const list = await co.listOrders(db, u.ql01);
    const vi = (code: string) => list.find((r) => r.code === code)!.statusVi;
    expect(vi(none.code)).toBe("Khách đã khai, chờ báo giá");
    expect(vi(quoted.code)).toBe("Đã báo giá, chờ khách đồng ý");
    expect(vi(pickup.code)).toBe("Khách đã chốt, chờ tài xế lấy");
    expect(vi(drop.code)).toBe("Khách đã chốt, chờ mang hàng tới");
    expect((await co.orderDetail(db, u.ql01, quoted.code)).statusVi).toBe("Đã báo giá, chờ khách đồng ý");
  });
});
