// @vitest-environment node
import { vnToday } from "@/lib/format";
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import { ServiceError, type StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import { inspected, quoteAccepted } from "./flow-helpers";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as pa from "@/server/c/partner";
import * as lg from "@/server/c/ledger";
import * as dash from "@/server/c/dashboard";
import { setClock } from "@/server/clock";

// Unusual and rare situations: double taps (two requests at once), out-of-range values, stale links,
// scans that repeat or do not belong. Each test states the safe outcome the app must give.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const declareInput = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "receiver", codVnd: 500000, parcels: 2, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }],
  noProhibited: true, policyAccepted: true, ...over,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-9000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

async function declared(over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput(over));
  await quoteAccepted(db, u.ql01, code, token);
  const v = (await co.customerView(db, token))!;
  return { code, token, parcels: v.parcels, pin: v.pickupPayload!.split(":")[2] };
}

async function atAgency(over: Partial<co.DeclareInput> = {}) {
  const o = await declared(over);
  await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
  for (const p of o.parcels) await ho.receiveItem(db, u.kho01, id, p);
  await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  return o;
}

async function checked(over: Partial<co.DeclareInput> = {}) {
  const o = await atAgency(over);
  const d = declareInput(over);
  await co.startCheck(db, u.kho01, o.code);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels: d.parcels, items: d.items.reduce((t, i) => t + i.qty, 0), weightKg: d.weightKg });
  return o;
}

// Order handed to the partner, ready to deliver.
async function atPartner(over: Partial<co.DeclareInput> = {}) {
  const o = await checked(over);
  const { code: box } = await bx.createBox(db, u.kho01, { routeId });
  await bx.addToBox(db, u.kho01, box, o.code, declareInput(over).parcels);
  await bx.measureBox(db, u.kho01, box, { kg: 7, l: 50, w: 40, h: 30 });
  await bx.sealBox(db, u.kho01, box, { sealNo: "SEAL-77", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
  const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
  const ext = (await db.query<{ ext_code: string }>("select ext_code from c_boxes where code = $1", [box])).rows[0].ext_code;
  await ho.receiveItem(db, u.xegom, load.id, ext);
  await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
  const give = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${box}`], tripCode: trip });
  return { ...o, box, ext, trip, giveId: give.id };
}

async function partnerReceives(o: Awaited<ReturnType<typeof atPartner>>, sealNo = "SEAL-77") {
  const mediaId = await photo(u.doitac, `box:${o.box}`, "seal_arrival");
  await ho.receiveItem(db, u.doitac, o.giveId, o.ext, { sealNo, mediaId });
  await ho.confirmHandover(db, u.doitac, o.giveId, { allowMissing: false });
}

const settle = async <T,>(ps: Promise<T>[]) => (await Promise.allSettled(ps)).map((r) => r.status);

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "kho02", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

describe("values out of range", () => {
  test("a COD above what the books can hold is refused with a readable message, not a server error", async () => {
    const { token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    const err = await co.declare(db, token, declareInput({ codVnd: 3_000_000_000 })).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(String(err.message)).toMatch(/thu hộ/i);
  });

  test("a tiny weight that would be stored as 0 kg is refused", async () => {
    const { token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    const err = await co.declare(db, token, declareInput({ weightKg: 0.004 })).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
  });

  test("text full of markup, emoji and very long input is stored as plain, capped text", async () => {
    const evil = `<script>alert(1)</script><img src=x onerror=alert(2)> 😀 ${"A".repeat(5000)}`;
    const o = await declared({ receiverName: evil, senderName: evil });
    const dOwner = await co.orderDetail(db, u.owner, o.code);
    expect(dOwner.receiver?.name.length).toBeLessThanOrEqual(120);
    expect(dOwner.receiver?.name.startsWith("<script>")).toBe(true); // kept as text; screens escape it
    expect((await co.orderDetail(db, u.ql01, o.code)).receiver?.name).toBe("Đã ẩn (chỉ chủ hệ thống)");
  });
});

describe("money and weight limits everywhere", () => {
  test("warehouse weight, box size, partner COD, ledger and customer payment amounts are capped with clear messages", async () => {
    const o = await atAgency();
    await co.startCheck(db, u.kho01, o.code);
    await inspected(db, u.kho01, o.code);
    await expect(co.submitCheck(db, u.kho01, o.code, { parcels: 2, items: 2, weightKg: 0.001 })).rejects.toBeInstanceOf(ServiceError);
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await expect(bx.measureBox(db, u.kho01, box, { kg: 7, l: 1e9, w: 40, h: 30 })).rejects.toBeInstanceOf(ServiceError);
    await expect(co.recordCustomerPayment(db, u.ql01, o.code, { amountVnd: 5_000_000_000, method: "Tiền mặt", note: "" })).rejects.toBeInstanceOf(ServiceError);
    await expect(lg.recordAgencyEntry(db, u.owner, { agencyId: u.ql01.agencyId!, kind: "payment", amountVnd: 5_000_000_000, note: "x" })).rejects.toBeInstanceOf(ServiceError);
  });

  test("a refund needs a reason and cannot exceed what was paid", async () => {
    const o = await atAgency();
    await co.recordCustomerPayment(db, u.ql01, o.code, { amountVnd: 100_000, method: "Tiền mặt", note: "" }, "pay-refund-0001");
    await expect(co.recordCustomerPayment(db, u.ql01, o.code, { amountVnd: -50_000, method: "Tiền mặt", note: "" }, "pay-refund-0002")).rejects.toThrow(/lý do/);
    await expect(co.recordCustomerPayment(db, u.ql01, o.code, { amountVnd: -150_000, method: "Tiền mặt", note: "khách hủy" }, "pay-refund-0003")).rejects.toThrow(/tối đa/);
    await expect(co.recordCustomerPayment(db, u.ql01, o.code, { amountVnd: -100_000, method: "Tiền mặt", note: "khách hủy" }, "pay-refund-0004")).resolves.toMatchObject({ replayed: false });
  });

  test("agency totals above 2.1 billion VND still add up (64-bit sums)", async () => {
    for (let i = 0; i < 3; i++) await lg.recordAgencyEntry(db, u.owner, { agencyId: u.ql01.agencyId!, kind: "adjustment", amountVnd: 1_000_000_000, note: `điều chỉnh ${i}` });
    const l = (await lg.agencyLedger(db, u.owner)).find((a) => a.agencyId === u.ql01.agencyId)!;
    expect(l.balanceVnd).toBeGreaterThanOrEqual(3_000_000_000);
    const today = vnToday();
    const rep = await lg.periodReport(db, u.owner, today, today);
    expect(rep.find((r) => r.agencyCode === "01")!.balanceVnd).toBeGreaterThanOrEqual(3_000_000_000);
  });
});

describe("double taps (two identical requests at the same moment)", () => {
  test("declaring twice at once creates the parcels once", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await settle([co.declare(db, token, declareInput({ parcels: 3 })), co.declare(db, token, declareInput({ parcels: 3 }))]);
    const n = (await db.query<{ c: number }>("select count(*)::int as c from c_parcels where order_code = $1", [code])).rows[0].c;
    expect(n).toBe(3);
  });

  test("confirming the same handover twice at once moves custody once and leaves one confirmed handover", async () => {
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    for (const p of o.parcels) await ho.receiveItem(db, u.kho01, id, p);
    const r = await settle([ho.confirmHandover(db, u.kho01, id, { allowMissing: false }), ho.confirmHandover(db, u.kho01, id, { allowMissing: false })]);
    expect(r.filter((s) => s === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const held = (await db.query<{ c: number }>("select count(*)::int as c from c_custody where subject like $1 and holder_user_id = $2", [`parcel:${o.code}-%`, u.kho01.id])).rows[0].c;
    expect(held).toBe(2);
    expect((await co.orderDetail(db, u.ql01, o.code)).status).toBe("received");
    const closed = (await db.query<{ c: number }>("select count(*)::int as c from c_handovers where id = $1 and status = 'confirmed'", [id])).rows[0].c;
    expect(closed).toBe(1);
  });

  test("delivering twice at once records the collected COD once", async () => {
    const o = await atPartner();
    await partnerReceives(o);
    await settle([pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000 }), pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000 })]);
    const rows = (await db.query<{ kind: string }>("select kind from c_ledger_cod where order_code = $1 and stage = 'collected' order by kind", [o.code])).rows;
    // One COD line and, since the receiver pays the freight, one freight line (audit 21/11/2026).
    expect(rows.map((r) => r.kind)).toEqual(["cod", "freight"]);
  });

  test("recording the same COD hop twice at once cannot move more than was collected", async () => {
    const o = await atPartner();
    await partnerReceives(o);
    await pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000 });
    await settle([
      lg.recordCod(db, u.owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: 500000 }),
      lg.recordCod(db, u.owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: 500000 }),
    ]);
    const t = (await db.query<{ t: number }>("select coalesce(sum(amount_vnd),0)::int as t from c_ledger_cod where order_code = $1 and stage = 'remitted_to_owner'", [o.code])).rows[0].t;
    expect(t).toBe(500000);
  });

  test("two staff adding the same order to two boxes at once cannot box more parcels than it has", async () => {
    const o = await checked();
    const b1 = (await bx.createBox(db, u.kho01, { routeId })).code;
    const b2 = (await bx.createBox(db, u.kho01, { routeId })).code;
    await settle([bx.addToBox(db, u.kho01, b1, o.code, 2), bx.addToBox(db, u.kho01, b2, o.code, 2)]);
    const t = (await db.query<{ t: number }>("select coalesce(sum(parcels),0)::int as t from c_box_items where order_code = $1", [o.code])).rows[0].t;
    expect(t).toBe(2);
  });
});

describe("scans that repeat or do not belong", () => {
  test("pickup with the same parcel scanned twice (the other missing) counts it once and blocks the order as short", async () => {
    const o = await declared();
    const r = await ho.pickup(db, u.tx01, o.code, o.pin, [o.parcels[0], o.parcels[0]]);
    expect(r.received).toBe(1);
    expect(r.missing).toEqual([o.parcels[1]]);
    const d = await co.orderDetail(db, u.ql01, o.code);
    expect(d.status).toBe("blocked");
    expect(d.blockReason).toMatch(/Thiếu kiện/);
  });

  test("a handover can only list parcels the giver holds", async () => {
    const o = await declared(); // parcels are still with the customer
    await expect(ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) })).rejects.toThrow();
  });

  test("listing the same parcel twice in one handover is refused or counted once", async () => {
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const subjects = [`parcel:${o.parcels[0]}`, `parcel:${o.parcels[0]}`, `parcel:${o.parcels[1]}`];
    const made = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects }).catch(() => null);
    if (made) {
      const n = (await db.query<{ c: number }>("select count(*)::int as c from c_handover_items where handover_id = $1", [made.id])).rows[0].c;
      expect(n).toBe(2);
    }
  });

  test("scanning in lower case or with spaces still matches; scanning twice changes nothing", async () => {
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    await ho.receiveItem(db, u.kho01, id, `  ${o.parcels[0].toLowerCase()} `);
    await ho.receiveItem(db, u.kho01, id, o.parcels[0]);
    await expect(ho.confirmHandover(db, u.kho01, id, { allowMissing: false })).rejects.toThrow(/Còn thiếu 1/);
  });

  test("a closed handover takes no more scans", async () => {
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
    for (const p of o.parcels) await ho.receiveItem(db, u.kho01, id, p);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
    await expect(ho.receiveItem(db, u.kho01, id, o.parcels[0])).rejects.toThrow();
    await expect(ho.confirmHandover(db, u.kho01, id, { allowMissing: false })).rejects.toThrow();
  });
});

describe("stale links", () => {
  test("after a new link is made, the old one stops working", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await co.regenerateLink(db, u.ql01, code);
    expect(await co.customerView(db, token)).toBeNull();
    await expect(co.declare(db, token, declareInput())).rejects.toThrow(/Link không hợp lệ/);
  });

  test("a cancelled order cannot be declared through its old link", async () => {
    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await co.cancelOrder(db, u.ql01, code, "Khách không gửi nữa");
    await expect(co.declare(db, token, declareInput())).rejects.toThrow();
  });
});

describe("partner arrival and delivery", () => {
  test("the arrival seal number typed in lower case or with spaces is not a mismatch", async () => {
    const o = await atPartner();
    await partnerReceives(o, " seal-77 ");
    const inc = (await db.query("select 1 from c_incidents where subject = $1 and type = 'seal_mismatch'", [`box:${o.box}`])).rows;
    expect(inc.length).toBe(0);
  });

  test("a really different seal number still opens a mismatch incident", async () => {
    const o = await atPartner();
    await partnerReceives(o, "SEAL-99");
    const inc = (await db.query("select 1 from c_incidents where subject = $1 and type = 'seal_mismatch'", [`box:${o.box}`])).rows;
    expect(inc.length).toBe(1);
  });

  test("a resent wrong-seal scan (reply lost) still says the box is held", async () => {
    const o = await atPartner();
    const mediaId = await photo(u.doitac, `box:${o.box}`, "seal_arrival");
    const opId = `u${u.doitac.id}-replay-held-0001`;
    expect(await ho.receiveItem(db, u.doitac, o.giveId, o.ext, { sealNo: "SEAL-99", mediaId }, opId)).toMatchObject({ held: true });
    expect(await ho.receiveItem(db, u.doitac, o.giveId, o.ext, { sealNo: "SEAL-99", mediaId }, opId)).toMatchObject({ replayed: true, held: true });
  });

  test("collecting less than the COD needs a reason; with a reason it is recorded and the agency is told", async () => {
    const o = await atPartner();
    await partnerReceives(o);
    await expect(pa.deliver(db, u.doitac, o.code, { collectedVnd: 300000 })).rejects.toThrow(/lý do/);
    await pa.deliver(db, u.doitac, o.code, { collectedVnd: 300000, note: "Người nhận trả thiếu, hẹn chuyển khoản" });
    expect((await dash.notifications(db, u.ql01)).items.some((n) => n.kind === "cod_mismatch")).toBe(true);
  });

  test("paying the customer more than reached the agency is refused", async () => {
    const o = await atPartner();
    await partnerReceives(o);
    await pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000 });
    await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: 500000 });
    await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "paid_to_agency", amountVnd: 200000 });
    await expect(lg.recordCod(db, u.ql01, { orderCode: o.code, stage: "paid_to_customer", amountVnd: 500000 })).rejects.toThrow(/Chỉ còn 200\.000/);
    await expect(lg.recordCod(db, u.ql02, { orderCode: o.code, stage: "paid_to_customer", amountVnd: 100000 })).rejects.toThrow(/Không tìm thấy/);
  });
});

// Audit 21/11/2026 (10-bot review): trip and handover states that used to drift apart.
describe("trips and held boxes", () => {
  async function sealedBox(sealNo: string) {
    const o = await checked();
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, o.code, declareInput().parcels);
    await bx.measureBox(db, u.kho01, box, { kg: 7, l: 50, w: 40, h: 30 });
    await bx.sealBox(db, u.kho01, box, { sealNo, mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
    const ext = (await db.query<{ ext_code: string }>("select ext_code from c_boxes where code = $1", [box])).rows[0].ext_code;
    return { ...o, box, ext };
  }
  const tripStatus = async (code: string) => (await db.query<{ status: string }>("select status from c_trips where code = $1", [code])).rows[0].status;
  const boxStatus = async (code: string) => (await db.query<{ status: string }>("select status from c_boxes where code = $1", [code])).rows[0].status;
  async function load(trip: string, b: { box: string; ext: string }, confirm = true) {
    const h = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${b.box}`], tripCode: trip });
    if (confirm) {
      await ho.receiveItem(db, u.xegom, h.id, b.ext);
      await ho.confirmHandover(db, u.xegom, h.id, { allowMissing: false });
    }
    return h.id;
  }
  async function give(trip: string, b: { box: string; ext: string }, sealNo: string) {
    const h = await ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b.box}`], tripCode: trip });
    const mediaId = await photo(u.doitac, `box:${b.box}`, "seal_arrival");
    await ho.receiveItem(db, u.doitac, h.id, b.ext, { sealNo, mediaId });
    await ho.confirmHandover(db, u.doitac, h.id, { allowMissing: false });
  }

  test("a load still waiting for the driver keeps the trip open; it cannot be closed under it", async () => {
    const b1 = await sealedBox("S-1"), b2 = await sealedBox("S-2");
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    await load(trip, b1);
    const pending = await load(trip, b2, false);
    await give(trip, b1, "S-1");
    expect(await tripStatus(trip)).toBe("loading"); // was 'handed': the waiting box was not counted
    await expect(tr.closeTrip(db, u.owner, trip)).rejects.toThrow();

    await ho.receiveItem(db, u.xegom, pending, b2.ext);
    await ho.confirmHandover(db, u.xegom, pending, { allowMissing: false });
    await give(trip, b2, "S-2");
    expect(await tripStatus(trip)).toBe("handed");
    await tr.closeTrip(db, u.owner, trip);
    expect(await tripStatus(trip)).toBe("closed");
  });

  test("cancelling the waiting load lets the trip finish; a load cannot be confirmed onto a finished trip", async () => {
    const b1 = await sealedBox("S-1"), b2 = await sealedBox("S-2");
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    await load(trip, b1);
    const pending = await load(trip, b2, false);
    await give(trip, b1, "S-1");
    await ho.cancelHandover(db, u.kho01, pending);
    expect(await tripStatus(trip)).toBe("handed");
    expect(await boxStatus(b2.box)).toBe("sealed");

    // A load listed before the trip finished (made directly, as the old code allowed) is refused at confirm.
    const late = (await db.query<{ id: number }>(
      "insert into c_handovers (kind, agency_id, trip_code, from_user_id, to_user_id, status, created_by) values ('agency_trip',$1,$2,$3,$4,'pending',$3) returning id",
      [u.kho01.agencyId, trip, u.kho01.id, u.xegom.id],
    )).rows[0].id;
    await db.query("insert into c_handover_items (handover_id, subject) values ($1,$2)", [late, `box:${b2.box}`]);
    await ho.receiveItem(db, u.xegom, late, b2.ext).catch(() => undefined);
    await expect(ho.confirmHandover(db, u.xegom, late, { allowMissing: false })).rejects.toThrow(/đã giao xong hoặc đã đóng/);
    expect(await boxStatus(b2.box)).toBe("sealed");
    await expect(ho.createHandover(db, u.xegom, { kind: "trip_partner", subjects: [`box:${b1.box}`], tripCode: trip })).rejects.toThrow(/đã giao xong/);
  });

  test("a box held for a wrong seal, once the owner checked it, can be handed over with the seal it now has", async () => {
    const b = await sealedBox("S-1");
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    await load(trip, b);
    await give(trip, b, "OTHER-999");
    expect(await boxStatus(b.box)).toBe("held");
    await bx.releaseHeldBox(db, u.owner, b.box, "Đã mở kiểm, hàng đủ; niêm phong mới do kho trung chuyển dán");
    expect(await boxStatus(b.box)).toBe("in_trip");

    await give(trip, b, "OTHER-999"); // the honest re-handover: the seal actually on the box
    expect(await boxStatus(b.box)).toBe("handed");
    expect((await db.query("select 1 from c_incidents where subject = $1 and type = 'seal_mismatch'", [`box:${b.box}`])).rows).toHaveLength(1);
    expect((await db.query<{ status: string }>("select status from c_orders where code = $1", [b.code])).rows[0].status).toBe("handed");
    expect(await tripStatus(trip)).toBe("handed");
  });
});

// Audit 21/11/2026: the customer handed over only some parcels and the manager approved the shortage.
describe("pickup shortage approved by the manager", () => {
  const status = async (code: string) => (await db.query<{ status: string }>("select status from c_orders where code = $1", [code])).rows[0].status;
  async function shortPickup() {
    const o = await declared();
    await ho.pickup(db, u.tx01, o.code, o.pin, [o.parcels[0]]);
    expect(await status(o.code)).toBe("blocked");
    return o;
  }
  async function handIn(o: { parcels: string[] }) {
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: [`parcel:${o.parcels[0]}`] });
    await ho.receiveItem(db, u.kho01, id, o.parcels[0]);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
  }

  test("approved first, then the driver hands in what he has: the order reaches the warehouse and can be checked", async () => {
    const o = await shortPickup();
    await co.resolveBlock(db, u.ql01, o.code, { mode: "approve", reason: "Khách gửi 1 kiện, kiện 2 gửi sau" });
    expect(await status(o.code)).toBe("picked_up");
    await handIn(o);
    expect(await status(o.code)).toBe("received");
    await co.startCheck(db, u.kho01, o.code);
    expect(await status(o.code)).toBe("checking");
  });

  test("handed in first, approved later: the approval moves it straight to the warehouse", async () => {
    const o = await shortPickup();
    await handIn(o);
    expect(await status(o.code)).toBe("blocked");
    expect(await co.resolveBlock(db, u.ql01, o.code, { mode: "approve", reason: "Khách gửi 1 kiện" })).toMatchObject({ next: "received" });
    expect(await status(o.code)).toBe("received");
    const pic = (await db.query<{ pic_user_id: number }>("select pic_user_id from c_orders where code = $1", [o.code])).rows[0].pic_user_id;
    expect(Number(pic)).toBe(u.kho01.id);
  });

  test("approved but the driver still holds the parcel: it stays picked up", async () => {
    const o = await shortPickup();
    await co.resolveBlock(db, u.ql01, o.code, { mode: "approve", reason: "Khách gửi 1 kiện" });
    expect(await status(o.code)).toBe("picked_up");
  });
});

// E2E audit 21/11/2026: the driver's page reloads right after a confirm and showed "not found".
describe("driver keeps the page for a short while after confirming", () => {
  test("the load handover stays visible 30 minutes, then the access ends", async () => {
    const o = await checked();
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, o.code, declareInput().parcels);
    await bx.measureBox(db, u.kho01, box, { kg: 7, l: 50, w: 40, h: 30 });
    await bx.sealBox(db, u.kho01, box, { sealNo: "S-1", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const h = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
    const ext = (await db.query<{ ext_code: string }>("select ext_code from c_boxes where code = $1", [box])).rows[0].ext_code;
    await ho.receiveItem(db, u.xegom, h.id, ext);
    await ho.confirmHandover(db, u.xegom, h.id, { allowMissing: false });
    expect((await ho.handoverView(db, u.xegom, h.id)).status).toBe("confirmed");
    try {
      setClock(() => new Date(Date.now() + 31 * 60_000));
      await expect(ho.handoverView(db, u.xegom, h.id)).rejects.toThrow();
    } finally {
      setClock(null);
    }
  });
});

// Audit 21/11/2026: "người nhận trả" freight had no way to be collected or recorded (plan Q20: it travels on the
// COD book on its own lines and ends with the agency as the customer's freight payment).
describe("receiver-pays freight", () => {
  test("the partner sees and records it apart from the COD; it reaches the agency and clears the customer's balance", async () => {
    const o = await atPartner(); // payer: receiver, quote 120.000, COD 500.000
    await partnerReceives(o);
    const trip = await pa.partnerTrip(db, u.doitac, o.trip);
    expect(trip.shipments.find((x) => x.ref === o.code)).toMatchObject({ freightVnd: 120000, codVnd: 500000 });

    await expect(pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000, freightCollectedVnd: 0 })).rejects.toThrow(/Cước người nhận trả là 120\.000/);
    await pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000, freightCollectedVnd: 120000 });

    // COD settles against COD only: paying the sender the full 500.000 settles it, the freight is not owed to them.
    await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: 500000 });
    await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "paid_to_agency", amountVnd: 500000 });
    await lg.recordCod(db, u.ql01, { orderCode: o.code, stage: "paid_to_customer", amountVnd: 500000 });
    expect((await lg.codBook(db, u.owner)).find((c) => c.code === o.code)).toMatchObject({ collected: 500000, paidToCustomer: 500000 });
    await expect(lg.recordCod(db, u.owner, { orderCode: o.code, stage: "paid_to_customer", amountVnd: 1, kind: "freight" })).rejects.toThrow(/không trả cho khách gửi/);

    expect((await lg.freightBook(db, u.owner)).find((f) => f.code === o.code)).toMatchObject({ collected: 120000, atPartner: 120000 });
    await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "remitted_to_owner", amountVnd: 120000, kind: "freight" });
    await expect(lg.recordCod(db, u.owner, { orderCode: o.code, stage: "paid_to_agency", amountVnd: 120001, kind: "freight" })).rejects.toThrow(/Chỉ còn 120\.000/);
    await lg.recordCod(db, u.owner, { orderCode: o.code, stage: "paid_to_agency", amountVnd: 120000, kind: "freight" });
    expect((await lg.freightBook(db, u.ql01)).find((f) => f.code === o.code)).toMatchObject({ toAgency: 120000, atOwner: 0 });
    expect((await co.orderDetail(db, u.ql01, o.code)).custBalanceVnd).toBe(0);
  });

  test("collecting a different freight needs a reason and tells the agency", async () => {
    const o = await atPartner();
    await partnerReceives(o);
    await pa.deliver(db, u.doitac, o.code, { collectedVnd: 500000, freightCollectedVnd: 100000, note: "Người nhận chỉ trả 100.000 cước" });
    expect((await dash.notifications(db, u.ql01)).items.some((x) => x.kind === "cod_mismatch" && x.message.includes("cước"))).toBe(true);
  });
});


// Red team 17/12/2026.
describe("red team findings", () => {
  test("raising the checked parcel count is refused once a box holding the order is sealed (the box left without the rest)", async () => {
    const o = await checked();
    const { code: box } = await bx.createBox(db, u.kho01, { routeId });
    await bx.addToBox(db, u.kho01, box, o.code, declareInput().parcels);
    await bx.measureBox(db, u.kho01, box, { kg: 7, l: 50, w: 40, h: 30 });
    await bx.sealBox(db, u.kho01, box, { sealNo: "S-RT", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
    const v = (await db.query<{ version: number }>("select version from c_orders where code = $1", [o.code])).rows[0].version;
    await expect(co.editOrder(db, u.ql01, o.code, v, { checked_parcels: String(declareInput().parcels + 1) }, "đếm lại")).rejects.toThrow(/niêm phong/);
  });

  test("text cut at the length limit never splits an emoji (half a character broke the audit log write)", async () => {
    const o = await declared();
    const v = (await db.query<{ version: number }>("select version from c_orders where code = $1", [o.code])).rows[0].version;
    await co.editOrder(db, u.owner, o.code, v, { receiver_address: "a".repeat(499) + "😀" }, "địa chỉ dài");
    const saved = (await db.query<{ receiver_address: string }>("select receiver_address from c_orders where code = $1", [o.code])).rows[0].receiver_address;
    expect(saved).toBe("a".repeat(499));
  });
});

describe("red team findings: who is blamed", () => {
  test("a box missing at loading is charged to the account holding it, not to the manager who wrote the slip", async () => {
    const boxes: string[] = [];
    for (let k = 0; k < 2; k++) {
      const o = await checked();
      const { code: box } = await bx.createBox(db, u.kho01, { routeId });
      await bx.addToBox(db, u.kho01, box, o.code, declareInput().parcels);
      await bx.measureBox(db, u.kho01, box, { kg: 7, l: 50, w: 40, h: 30 });
      await bx.sealBox(db, u.kho01, box, { sealNo: `S-H${k}`, mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
      boxes.push(box);
    }
    const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
    const load = await ho.createHandover(db, u.ql01, { kind: "agency_trip", subjects: boxes.map((b) => `box:${b}`), tripCode: trip });
    const ext = (await db.query<{ ext_code: string }>("select ext_code from c_boxes where code = $1", [boxes[0]])).rows[0].ext_code;
    await ho.receiveItem(db, u.xegom, load.id, ext);
    await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: true });
    const inc = (await db.query<{ holder_user_id: number }>("select holder_user_id from c_incidents where subject = $1", [`box:${boxes[1]}`])).rows[0];
    expect(inc.holder_user_id).toBe(u.kho01.id);
  });
});

describe("red team findings: partner evidence", () => {
  test("the partner adds a delivery photo only once the order is handed to it", async () => {
    const o = await atPartner();
    await expect(md.assertCanUpload(db, u.doitac, `order:${o.code}`, "delivery")).rejects.toThrow(/chưa được bàn giao/);
    await md.assertCanUpload(db, u.doitac, `order:${o.code}`, "incident"); // a problem on the way can still be shown
    await partnerReceives(o);
    await md.assertCanUpload(db, u.doitac, `order:${o.code}`, "delivery");
  });
});
