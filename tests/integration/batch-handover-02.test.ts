// @vitest-environment node
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as bg from "@/server/c/bags";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as dash from "@/server/c/dashboard";
import { inspected, quoteAccepted } from "./flow-helpers";
import { countQueries } from "./query-count";

// Unit 02: handover confirm and trip load in a constant number of statements (query budget T2), same results.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const declareInput = (parcels: number): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "receiver", codVnd: 0, parcels, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }],
  noProhibited: true, policyAccepted: true,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-8000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

async function pickedUp(parcels: number) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput(parcels));
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  return { code, pin: view.pickupPayload!.split(":")[2], parcels: view.parcels };
}

async function checked(parcels: number) {
  const o = await pickedUp(parcels);
  await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
  for (const p of o.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  await co.startCheck(db, u.kho01, o.code);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels, items: 2, weightKg: 6 });
  return o.code;
}

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("driver → agency: 10 orders × 2 parcels", () => {
  test("pickup, scan and confirm stay within budget; two confirms at once: exactly one wins", async () => {
    const orders = [];
    for (let i = 0; i < 10; i++) orders.push(await pickedUp(2));
    const c = countQueries(db);
    await ho.pickup(c.db, u.tx01, orders[0].code, orders[0].pin, orders[0].parcels);
    const pickupQ = c.count();
    for (const o of orders.slice(1)) await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const parcels = orders.flatMap((o) => o.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: parcels.map((p) => `parcel:${p}`) });
    c.reset();
    await ho.receiveItem(c.db, u.kho01, id, parcels[0], undefined, "op-scan-00001");
    const scanQ = c.count();
    // Replay of the same op_id writes nothing.
    expect(await ho.receiveItem(db, u.kho01, id, parcels[0], undefined, "op-scan-00001")).toMatchObject({ replayed: true });
    for (const p of parcels.slice(1, -1)) await ho.receiveItem(db, u.kho01, id, p);
    c.reset();
    const both = await Promise.allSettled([
      ho.confirmHandover(c.db, u.kho01, id, { allowMissing: true }),
      ho.confirmHandover(c.db, u.kho01, id, { allowMissing: true }),
    ]);
    const confirmQ = c.count();
    console.log(`[unit02] pickup=${pickupQ} scan=${scanQ} confirm(driver_agency, 2 calls)=${confirmQ}`);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/bàn giao đã đóng/);
    expect(scanQ).toBeLessThanOrEqual(8);
    expect(pickupQ).toBeLessThanOrEqual(8);
    // 9 orders complete → received; the last one misses a parcel → blocked with an incident.
    for (const o of orders.slice(0, 9)) expect((await co.orderDetail(db, u.ql01, o.code)).status).toBe("received");
    const last = await co.orderDetail(db, u.ql01, orders[9].code);
    expect(last.status).toBe("blocked");
    expect(last.blockReason).toBe(`Thiếu kiện khi tài xế bàn giao về kho: ${parcels.at(-1)}`);
    expect(last.pic).toBe("Kho ĐL01");
    const moves = (await db.query<{ n: number }>("select count(*)::int as n from c_custody_moves where reason = 'handover_driver_agency'")).rows[0].n;
    expect(moves).toBe(19);
  }, 120_000);

  test("confirm of 10 orders × 2 parcels takes at most 15 statements", async () => {
    const orders = [];
    for (let i = 0; i < 10; i++) {
      const o = await pickedUp(2);
      await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
      orders.push(o);
    }
    const parcels = orders.flatMap((o) => o.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: parcels.map((p) => `parcel:${p}`) });
    for (const p of parcels) await ho.receiveItem(db, u.kho01, id, p);
    const c = countQueries(db);
    await ho.confirmHandover(c.db, u.kho01, id, { allowMissing: false });
    console.log(`[unit02] confirm(driver_agency 10x2)=${c.count()}`);
    expect(c.count()).toBeLessThanOrEqual(15);
    for (const o of orders) expect((await co.orderDetail(db, u.ql01, o.code)).status).toBe("received");
  }, 120_000);
});

describe("agency → trip → partner: 10 boxes × 5 orders", () => {
  test("load and partner handover stay within budget; freight per box matches the old code", async () => {
    const orders = [];
    for (let i = 0; i < 5; i++) orders.push(await checked(10));
    const c = countQueries(db);
    const boxes: string[] = [];
    let addQ = 0;
    for (let i = 0; i < 10; i++) {
      const { code } = await bx.createBox(db, u.kho01, { routeId });
      for (const [j, o] of orders.entries()) {
        c.reset();
        await bx.addToBox(i === 0 && j === 0 ? c.db : db, u.kho01, code, o, 1);
        if (i === 0 && j === 0) addQ = c.count();
      }
      await bx.measureBox(db, u.kho01, code, { kg: 3 + i * 2, l: 40 + i * 5, w: 30, h: 20 + i });
      await bx.sealBox(db, u.kho01, code, { sealNo: "SEAL-001", mediaId: await photo(u.kho01, `box:${code}`, "seal_departure") });
      boxes.push(code);
    }
    const { code: bag } = await bg.createMasterBag(db, u.kho01, { routeId });
    const extra = await bx.createBox(db, u.kho01, { routeId });
    const lone = await checked(1);
    await bx.addToBox(db, u.kho01, extra.code, lone, 1);
    await bx.measureBox(db, u.kho01, extra.code, { kg: 2, l: 10, w: 10, h: 10 });
    await bx.sealBox(db, u.kho01, extra.code, { sealNo: "SEAL-001", mediaId: await photo(u.kho01, `box:${extra.code}`, "seal_departure") });
    c.reset();
    await bg.addBoxToMasterBag(c.db, u.kho01, bag, extra.code);
    const bagQ = c.count();

    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: boxes.map((b) => `box:${b}`), tripCode: trip });
    for (const b of boxes) await ho.receiveItem(db, u.xegom, load.id, b);
    c.reset();
    await ho.confirmHandover(c.db, u.xegom, load.id, { allowMissing: false });
    const loadQ = c.count();
    for (const o of orders) expect((await co.orderDetail(db, u.ql01, o)).status).toBe("in_trip");

    const freight = (await db.query<{ box_code: string; amount_vnd: number; note: string }>("select box_code, amount_vnd, note from c_ledger_agency where kind = 'freight'")).rows;
    // Values the per-row code produced for this fixture before unit 02 (route divisor 5000, sample rate 10 000 ₫/kg).
    expect(boxes.map((b) => freight.filter((f) => f.box_code === b).map((f) => [Number(f.amount_vnd), f.note]))).toEqual(OLD_FREIGHT);

    const hand = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: boxes.map((b) => `box:${b}`), tripCode: trip });
    for (const b of boxes) {
      const ext = (await bx.boxDetail(db, u.kho01, b)).extCode;
      await ho.receiveItem(db, u.doitac, hand.id, ext, { sealNo: "SEAL-001", mediaId: await photo(u.doitac, `box:${b}`, "seal_arrival") });
    }
    c.reset();
    await ho.confirmHandover(c.db, u.doitac, hand.id, { allowMissing: false });
    const partnerQ = c.count();
    console.log(`[unit02] addToBox=${addQ} addBoxToMasterBag=${bagQ} confirm(agency_trip 10x5)=${loadQ} confirm(trip_partner 10x5)=${partnerQ}`);
    for (const o of orders) expect((await co.orderDetail(db, u.ql01, o)).status).toBe("handed");
    expect((await tr.tripManifest(db, u.owner, trip)).status).toBe("handed");
    expect(loadQ).toBeLessThanOrEqual(20);
    expect(partnerQ).toBeLessThanOrEqual(20);
  }, 180_000);
});

const OLD_FREIGHT = [5, 6, 7, 9, 11, 13, 15, 17, 19, 21].map((kg) => [[kg * 10000, `${kg} kg × 10.000 ₫/kg`]]);
