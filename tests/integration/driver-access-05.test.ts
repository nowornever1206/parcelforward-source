// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { setClock } from "@/server/clock";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as bg from "@/server/c/bags";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as dash from "@/server/c/dashboard";
import { custodyChain } from "@/server/c/custody";
import { dashboardData } from "@/server/c/pages";
import { searchTarget } from "@/server/c/search";
import { inspected, quoteAccepted } from "./flow-helpers";

// Unit 05: a driver sees only their open pickups and the trip they drive; access ends by itself when their last
// handover is confirmed (Q4); no driver response carries a customer field (invariant 9).

const PW = "demo-test-password-123";
const NOT_FOUND = "Không tìm thấy hoặc bạn không có quyền xem.";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const C = {
  senderName: "Lê Thị Bảomật", senderPhone: "0912333444", senderAddress: "9 Ngõ Kínđáo, Hà Nội",
  receiverName: "Phạm Văn Ẩndanh", receiverPhone: "0909888777", receiverProvince: "Đà Nẵng", receiverAddress: "21 Đường Riêngtư",
};
const declareInput = (parcels: number, sendMode: "pickup" | "dropoff" = "pickup"): co.DeclareInput => ({
  ...C, deliveryMode: "door", payer: "sender", codVnd: 0, parcels, weightKg: 4, items: [{ name: "Ấm trà", qty: 1 }], sendMode,
  noProhibited: true, policyAccepted: true,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-8005-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

async function declared(manager: StaffActor, opts: { parcels?: number; sendMode?: "pickup" | "dropoff"; quote?: boolean } = {}) {
  const { code, token } = await co.createDraft(db, manager, { senderPhone: C.senderPhone, routeId });
  await co.declare(db, token, declareInput(opts.parcels ?? 2, opts.sendMode));
  if (opts.quote !== false) await quoteAccepted(db, manager, code, token);
  const v = (await co.customerView(db, token))!;
  return { code, pin: v.pickupPayload?.split(":")[2] ?? "", parcels: v.parcels };
}

async function pickedUp() {
  const o = await declared(u.ql01);
  await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
  return o;
}

// Picked up, handed to the warehouse, counted: ready to box.
async function checked() {
  const o = await pickedUp();
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
  for (const p of o.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  await co.startCheck(db, u.kho01, o.code);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels: o.parcels.length, items: 1, weightKg: 4 });
  return o;
}

// One order in one sealed box in one sealed bag, loaded onto a trip driven by `xegom`.
async function loadedTrip() {
  const o = await checked();
  const { code: box } = await bx.createBox(db, u.kho01, { routeId });
  await bx.addToBox(db, u.kho01, box, o.code, o.parcels.length);
  await bx.measureBox(db, u.kho01, box, { kg: 4, l: 30, w: 30, h: 30 });
  await bx.sealBox(db, u.kho01, box, { sealNo: "S-05", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
  const { code: bag } = await bg.createMasterBag(db, u.kho01, { routeId });
  await bg.addBoxToMasterBag(db, u.kho01, bag, box);
  await bg.sealMasterBag(db, u.kho01, bag, { sealNo: "BAG-05", mediaId: await photo(u.kho01, `bag:${bag}`, "seal_departure") });
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
  const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`bag:${bag}`], tripCode: trip });
  await ho.receiveItem(db, u.xegom, load.id, bag);
  await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
  return { order: o, box, bag, trip, loadId: load.id };
}

const msg = (p: Promise<unknown>) => p.then(() => "allowed", (e: Error) => e.message);

// Any key that would carry the customer's identity, at any depth, and any piece of what the customer typed.
function customerFields(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => customerFields(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => [
    ...(/^(sender|receiver)|phone|address|province/i.test(k) ? [`${path}.${k}`] : []),
    ...customerFields(v, `${path}.${k}`),
  ]);
}
const leaks = (value: unknown) => {
  const text = JSON.stringify(value);
  return [C.senderName, "Bảomật", C.senderPhone, "333444", C.senderAddress, "Kínđáo", C.receiverName, "Ẩndanh", C.receiverPhone, "888777", C.receiverAddress, "Riêngtư", C.receiverProvince, "Đã ẩn"]
    .filter((p) => text.includes(p));
};
const clean = (label: string, value: unknown) => {
  expect(customerFields(value), label).toEqual([]);
  expect(leaks(value), label).toEqual([]);
};

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "tx02", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});
afterEach(() => setClock(null));

describe("a driver opens only their own pickups and trips", () => {
  test("driver of agency 01 cannot open a parcel, box, bag or trip of a trip they do not drive", async () => {
    const t = await loadedTrip();
    const parcel = t.order.parcels[0];
    const other = await declared(u.ql02, { quote: false }); // another agency's order: the reference "not found"
    const reference = await msg(co.orderDetail(db, u.tx01, other.code));
    expect(reference).toBe(NOT_FOUND);

    expect(await msg(co.orderDetail(db, u.tx01, t.order.code))).toBe(reference);
    expect(await msg(dash.resolveScan(db, u.tx01, parcel))).toBe(await msg(dash.resolveScan(db, u.tx01, other.parcels[0] ?? `${other.code}-P1`)));
    expect(await searchTarget(db, u.tx01, parcel)).toBe("/ops/orders");
    expect(await msg(custodyChain(db, u.tx01, t.order.code))).toBe(reference);
    expect(await msg(bx.boxDetail(db, u.tx01, t.box))).toBe(reference);
    expect(await msg(bg.masterBagDetail(db, u.tx01, t.bag))).toBe(reference);
    expect(await msg(tr.tripManifest(db, u.tx01, t.trip))).toBe(reference);
    expect(await msg(ho.handoverView(db, u.tx01, t.loadId))).toBe(reference);
    expect(await searchTarget(db, u.tx01, t.box)).toBe("/ops/orders");
    expect(await searchTarget(db, u.tx01, t.bag)).toBe("/ops/orders");
    expect((await tr.listTrips(db, u.tx01)).map((x) => x.code)).not.toContain(t.trip);
    expect((await co.listOrders(db, u.tx01)).map((x) => x.code)).not.toContain(t.order.code);

    // The driver of the trip does see the box, the bag and the trip while it is loading.
    expect((await bx.boxDetail(db, u.xegom, t.box)).code).toBe(t.box);
    expect((await bg.masterBagDetail(db, u.xegom, t.bag)).code).toBe(t.bag);
    expect((await tr.tripManifest(db, u.xegom, t.trip)).code).toBe(t.trip);
    expect(await searchTarget(db, u.xegom, t.bag)).toBe(`/ops/bags/${t.bag}`);
  }, 120_000);

  test("pickup: access ends when the driver → agency handover is confirmed", async () => {
    const o = await pickedUp();
    expect((await co.orderDetail(db, u.tx01, o.code)).code).toBe(o.code);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    // Still theirs while the warehouse has not confirmed.
    expect((await dash.resolveScan(db, u.tx01, o.parcels[0])).href).toBe(`/ops/orders/${o.code}`);
    for (const p of o.parcels) await ho.receiveItem(db, u.kho01, id, p);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });

    expect(await msg(co.orderDetail(db, u.tx01, o.code))).toBe(NOT_FOUND);
    expect(await msg(custodyChain(db, u.tx01, o.code))).toBe(NOT_FOUND);
    expect(await msg(dash.resolveScan(db, u.tx01, o.parcels[0]))).not.toBe("allowed");
    expect(await searchTarget(db, u.tx01, o.parcels[0])).toBe("/ops/orders");
    expect((await co.listOrders(db, u.tx01)).map((x) => x.code)).not.toContain(o.code);
    expect((await ho.parcelsHeldBy(db, u.tx01))).toEqual([]);
    // The slip itself stays readable for the 30-minute result window, then goes too.
    expect((await ho.handoverView(db, u.tx01, id)).status).toBe("confirmed");
    const later = Date.now() + ho.DRIVER_AFTER_CLOSE_MS + 60_000;
    setClock(() => new Date(later));
    expect(await msg(ho.handoverView(db, u.tx01, id))).toBe(NOT_FOUND);
    // The owner keeps the history.
    expect((await co.orderDetail(db, u.owner, o.code)).status).toBe("received");
  }, 120_000);

  test("trip: access ends when the partner confirms the last handover", async () => {
    const t = await loadedTrip();
    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`bag:${t.bag}`], tripCode: t.trip });
    expect((await bx.boxDetail(db, u.xegom, t.box)).code).toBe(t.box); // pending: still theirs
    const ext = (await bx.boxDetail(db, u.owner, t.box)).extCode;
    await ho.receiveItem(db, u.doitac, hand.id, ext, { sealNo: "S-05", mediaId: await photo(u.doitac, `box:${t.box}`, "seal_arrival") });
    await ho.confirmHandover(db, u.doitac, hand.id, { allowMissing: false });

    expect(await msg(bx.boxDetail(db, u.xegom, t.box))).toBe(NOT_FOUND);
    expect(await msg(bg.masterBagDetail(db, u.xegom, t.bag))).toBe(NOT_FOUND);
    expect(await searchTarget(db, u.xegom, t.box)).toBe("/ops/orders");
    expect(await searchTarget(db, u.xegom, t.bag)).toBe("/ops/orders");
    expect((await tr.listTrips(db, u.xegom)).map((x) => x.code)).not.toContain(t.trip);
    // Trip summary: the result window, then gone; the owner still sees it.
    expect((await tr.tripManifest(db, u.xegom, t.trip)).status).toBe("handed");
    const later = Date.now() + ho.DRIVER_AFTER_CLOSE_MS + 60_000;
    setClock(() => new Date(later));
    expect(await msg(tr.tripManifest(db, u.xegom, t.trip))).toBe(NOT_FOUND);
    expect(await msg(ho.handoverView(db, u.xegom, hand.id))).toBe(NOT_FOUND);
    expect((await tr.tripManifest(db, u.owner, t.trip)).status).toBe("handed");
  }, 120_000);
});

describe("Đơn chờ lấy", () => {
  test("only quote-accepted pickup orders of the driver's agency, not yet picked up", async () => {
    const ready = await declared(u.ql01);
    const dropoff = await declared(u.ql01, { sendMode: "dropoff" });
    const unquoted = await declared(u.ql01, { quote: false });
    const taken = await pickedUp();
    const otherAgency = await declared(u.ql02);
    const codes = (await co.pickupQueue(db, u.tx01)).map((r) => r.code);
    expect(codes).toContain(ready.code);
    for (const c of [dropoff.code, unquoted.code, taken.code, otherAgency.code]) expect(codes).not.toContain(c);
    expect((await co.pickupQueue(db, u.tx02)).map((r) => r.code)).toEqual([otherAgency.code]);
    expect(await co.pickupQueue(db, u.xegom)).toEqual([]); // no agency, no pickups
    expect((await dashboardData(db, u.tx01)).toPick.map((r) => r.code)).toEqual(codes);
    for (const who of [u.kho01, u.ql01, u.owner, u.doitac]) expect(await msg(co.pickupQueue(db, who))).not.toBe("allowed");
  }, 120_000);
});

describe("invariant 9: no driver response has a customer field", () => {
  test("pickup driver and trip driver, every screen they reach", async () => {
    const queued = await declared(u.ql01);
    const o = await pickedUp();
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    clean("pickupQueue", await co.pickupQueue(db, u.tx01));
    clean("listOrders", await co.listOrders(db, u.tx01));
    clean("orderDetail queued", await co.orderDetail(db, u.tx01, queued.code));
    clean("orderDetail held", await co.orderDetail(db, u.tx01, o.code));
    clean("custodyChain", await custodyChain(db, u.tx01, o.code));
    clean("handoverView", await ho.handoverView(db, u.tx01, id));
    clean("dashboard", await dashboardData(db, u.tx01));
    clean("notifications", await dash.notifications(db, u.tx01, 50));

    const t = await loadedTrip();
    clean("boxDetail", await bx.boxDetail(db, u.xegom, t.box));
    clean("masterBagDetail", await bg.masterBagDetail(db, u.xegom, t.bag));
    clean("tripManifest", await tr.tripManifest(db, u.xegom, t.trip));
    clean("listTrips", await tr.listTrips(db, u.xegom));
    clean("load slip", await ho.handoverView(db, u.xegom, t.loadId));
    clean("xegom dashboard", await dashboardData(db, u.xegom));
    // The rule is about drivers: a manager still gets the (masked) fields.
    expect(customerFields(await co.orderDetail(db, u.ql01, o.code)).length).toBeGreaterThan(0);
  }, 120_000);
});
