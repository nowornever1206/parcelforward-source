// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import { inspected, quoteAccepted } from "./flow-helpers";
import * as ho from "@/server/c/handover";
import * as bx from "@/server/c/boxes";
import * as md from "@/server/c/media";
import * as tr from "@/server/c/trips";
import * as lg from "@/server/c/ledger";
import * as dash from "@/server/c/dashboard";
import * as rt from "@/server/c/routes";
import * as st from "@/server/c/settings";
import * as lim from "@/server/c/limits";
import * as asg from "@/server/c/assign";
import { setClock } from "@/server/clock";

// Owner administration of the consolidation area (plan 07: B1, B2, B5, G1) on a real PGlite database.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

const declareInput = (over: Partial<co.DeclareInput> = {}): co.DeclareInput => ({
  senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế, Hà Nội",
  receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "34 Lê Lợi, Quận 1",
  deliveryMode: "door", payer: "receiver", codVnd: 0, parcels: 1, weightKg: 6, items: [{ name: "Áo khoác", qty: 2 }],
  noProhibited: true, policyAccepted: true, ...over,
});

let mediaSeq = 0;
async function photo(actor: StaffActor, owner: string, purpose: md.Purpose) {
  const id = `00000000-0000-4000-8000-${String(++mediaSeq).padStart(12, "0")}`;
  await md.recordMedia(db, actor, { id, owner, purpose, kind: "photo", fileName: "p.jpg", mime: "image/jpeg", sizeBytes: 1000 });
  return id;
}

async function declaredOrder(over: Partial<co.DeclareInput> = {}) {
  const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
  await co.declare(db, token, declareInput(over));
  await quoteAccepted(db, u.ql01, code, token);
  const view = (await co.customerView(db, token))!;
  return { code, token, pin: view.pickupPayload!.split(":")[2], parcels: view.parcels };
}

async function orderAtAgency(receiver = u.kho01) {
  const o = await declaredOrder();
  await ho.pickup(db, u.tx01, o.code, o.pin, o.parcels);
  const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: o.parcels.map((p) => `parcel:${p}`) });
  for (const p of o.parcels) await ho.receiveItem(db, receiver, id, p);
  await ho.confirmHandover(db, receiver, id, { allowMissing: false });
  return o;
}

async function loadedBox() {
  const o = await orderAtAgency();
  await co.startCheck(db, u.kho01, o.code);
  await inspected(db, u.kho01, o.code);
  await co.submitCheck(db, u.kho01, o.code, { parcels: 1, items: 2, weightKg: 6 });
  const { code: box } = await bx.createBox(db, u.kho01, { routeId });
  await bx.addToBox(db, u.kho01, box, o.code, 1);
  await bx.measureBox(db, u.kho01, box, { kg: 7, l: 50, w: 40, h: 30 }); // billable 12 kg
  await bx.sealBox(db, u.kho01, box, { sealNo: "SEAL-1", mediaId: await photo(u.kho01, `box:${box}`, "seal_departure") });
  const ext = (await bx.boxDetail(db, u.kho01, box)).extCode;
  const { code: trip } = await tr.createTrip(db, u.owner, { routeId, driverId: u.xegom.id, partnerId: u.doitac.id });
  const load = await ho.createHandover(db, u.kho01, { kind: "agency_trip", subjects: [`box:${box}`], tripCode: trip });
  await ho.receiveItem(db, u.xegom, load.id, ext);
  await ho.confirmHandover(db, u.xegom, load.id, { allowMissing: false });
  return box;
}

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "kho02", "tx02", "xegom", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

afterEach(async () => {
  setClock(null);
  await db.close();
});

describe("B1: routes and consolidation price", () => {
  test("only the owner manages routes; saving a real price removes the sample flag and is audited", async () => {
    await expect(rt.updateRoute(db, u.ql01, routeId, { name: "x", ratePerKgVnd: 1, divisor: 5000 })).rejects.toThrow(/quyền/);
    expect((await rt.listAllRoutes(db, u.owner))[0]).toMatchObject({ ratePerKgVnd: 10000, rateIsSample: true, active: true });

    await expect(rt.updateRoute(db, u.owner, routeId, { name: "Hà Nội → TP.HCM", ratePerKgVnd: 0, divisor: 5000 })).rejects.toThrow(/Giá/);
    await expect(rt.updateRoute(db, u.owner, routeId, { name: "Hà Nội → TP.HCM", ratePerKgVnd: 30, divisor: 5000 })).rejects.toThrow(/từ 1\.000/); // "30.000" typed with a dot
    await expect(rt.updateRoute(db, u.owner, routeId, { name: "Hà Nội → TP.HCM", ratePerKgVnd: 15000, divisor: 999 })).rejects.toThrow(/Số chia/);
    await rt.updateRoute(db, u.owner, routeId, { name: "Hà Nội → TP.HCM", ratePerKgVnd: 15000, divisor: 6000 });
    expect((await rt.listAllRoutes(db, u.owner))[0]).toMatchObject({ ratePerKgVnd: 15000, divisor: 6000, rateIsSample: false });

    const log = (await db.query<{ detail: { changes: { field: string; from: unknown; to: unknown }[] } }>("select detail from audit_log where action = 'c.route.updated' and outcome = 'success'")).rows;
    expect(log).toHaveLength(1);
    expect(log[0].detail.changes).toEqual(expect.arrayContaining([
      { field: "rate_per_kg_vnd", from: 10000, to: 15000 }, { field: "divisor", from: 5000, to: 6000 }, { field: "rate_is_sample", from: true, to: false },
    ]));
  });

  test("add and disable a route: a disabled route cannot take new orders", async () => {
    const { id } = await rt.createRoute(db, u.owner, { code: "hn-dn", name: "Hà Nội → Đà Nẵng", ratePerKgVnd: 8000, divisor: 5000 });
    await expect(rt.createRoute(db, u.owner, { code: "HN-DN", name: "Trùng", ratePerKgVnd: 8000, divisor: 5000 })).rejects.toThrow(/đã có/);
    expect((await dash.listRoutes(db)).map((r) => r.code)).toEqual(["HN-DN", "HN-HCM", "INTL-ELLIE"]); // plan 11 adds the international route
    await rt.setRouteActive(db, u.owner, id, false);
    expect((await dash.listRoutes(db)).map((r) => r.code)).toEqual(["HN-HCM", "INTL-ELLIE"]);
    await expect(co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId: id })).rejects.toThrow(/Tuyến không hợp lệ/);
    expect((await db.query("select 1 from audit_log where action in ('c.route.created','c.route.disabled') and outcome = 'success'")).rows).toHaveLength(2);
  });

  test("a new price applies only to boxes loaded after it; freight already recorded is unchanged", async () => {
    const first = await loadedBox();
    await rt.updateRoute(db, u.owner, routeId, { name: "Hà Nội → TP.HCM", ratePerKgVnd: 15000, divisor: 5000 });
    const second = await loadedBox();
    const entries = (await lg.agencyLedger(db, u.ql01))[0].entries.filter((e) => e.kind === "freight");
    expect(entries.find((e) => e.boxCode === first)!.amountVnd).toBe(120000);
    expect(entries.find((e) => e.boxCode === second)!.amountVnd).toBe(180000);
  });
});

describe("B2: consolidation settings", () => {
  test("owner sees every threshold with a description and default; others cannot change them", async () => {
    const list = await st.consolidationSettings(db, u.owner);
    expect(list.map((s) => s.key)).toEqual(expect.arrayContaining(["c_sla_declare_hours", "c_sla_check_hours", "c_sla_handover_minutes", "c_weight_tolerance_pct", "c_cod_cap_vnd", "c_link_days"]));
    for (const s of list) { expect(s.description.length).toBeGreaterThan(10); expect(s.value).toBe(s.defaultValue); }
    await expect(st.saveConsolidationSettings(db, u.ql01, { c_link_days: "3" })).rejects.toThrow(/quyền/);
    await expect(st.saveConsolidationSettings(db, u.owner, { c_link_days: "0" })).rejects.toThrow(/Hạn link/);
    await expect(st.saveConsolidationSettings(db, u.owner, { c_weight_tolerance_pct: "abc" })).rejects.toThrow(/số nguyên/);
  });

  test("dashboard warnings, weight tolerance, COD cap and link validity follow the new values at once; the change is audited", async () => {
    const o = await orderAtAgency();
    await db.query("update c_orders set updated_at = now() - interval '2 hours' where code = $1", [o.code]);
    expect((await dash.slaAlerts(db, u.ql01)).map((a) => a.subject)).not.toContain(o.code);
    await st.saveConsolidationSettings(db, u.owner, { c_sla_check_hours: "1", c_weight_tolerance_pct: "50", c_cod_cap_vnd: "100000", c_link_days: "2" });
    const alert = (await dash.slaAlerts(db, u.ql01)).find((a) => a.subject === o.code);
    expect(alert?.text).toMatch(/quá 1 giờ/);

    await co.startCheck(db, u.kho01, o.code);
    await inspected(db, u.kho01, o.code);
    expect((await co.submitCheck(db, u.kho01, o.code, { parcels: 1, items: 2, weightKg: 8 })).weightWarning).toBe(false); // 33% < 50%

    const { code, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000222", routeId });
    const exp = new Date((await co.orderDetail(db, u.ql01, code)).linkExpiresAt!).getTime();
    expect(Math.round((exp - Date.now()) / 86400000)).toBe(2);
    await co.declare(db, token, declareInput({ codVnd: 500000 }));
    await quoteAccepted(db, u.ql01, code, token);
    expect((await dash.notifications(db, u.ql01)).items.some((i) => i.kind === "cod_cap" && i.subject === code)).toBe(true);

    const log = (await db.query<{ detail: { changes: { key: string; from: unknown; to: unknown }[] } }>("select detail from audit_log where action = 'c.settings.saved'")).rows;
    expect(log[0].detail.changes).toEqual(expect.arrayContaining([{ key: "c_sla_check_hours", from: 24, to: 1 }]));
  });
});

describe("G1: staff see only the orders assigned to them", () => {
  test("manager assigns an order to a staff account; that staff sees it, other staff do not; the manager sees all", async () => {
    await dash.createAccount(db, u.owner, { email: "kho01b@demo.test", name: "Kho ĐL01 B", role: "staff", agencyId: u.ql01.agencyId!, password: PW });
    const b = (await login(db, "kho01b@demo.test", PW)).user;
    const mine = await orderAtAgency(u.kho01); // kho01 received it: responsible until someone is assigned
    const other = await orderAtAgency(u.kho01);

    expect((await co.listOrders(db, u.kho01)).map((o) => o.code).sort()).toEqual([mine.code, other.code].sort());
    expect(await co.listOrders(db, b)).toEqual([]);

    await expect(asg.assignOrder(db, u.kho01, other.code, b.id)).rejects.toThrow(/quyền/);
    await expect(asg.assignOrder(db, u.ql01, other.code, u.kho02.id)).rejects.toThrow(/nhân viên của đại lý/);
    await expect(asg.assignOrder(db, u.ql02, other.code, u.kho02.id)).rejects.toThrow(/Không tìm thấy/);
    await asg.assignOrder(db, u.ql01, other.code, b.id);

    expect((await co.listOrders(db, u.kho01)).map((o) => o.code)).toEqual([mine.code]);
    await expect(co.orderDetail(db, u.kho01, other.code)).rejects.toThrow(/Không tìm thấy/);
    expect((await co.listOrders(db, b)).map((o) => o.code)).toEqual([other.code]);
    expect((await co.orderDetail(db, b, other.code)).assignee).toBe("Kho ĐL01 B");
    expect((await co.listOrders(db, u.ql01)).map((o) => o.code).sort()).toEqual([mine.code, other.code].sort());
    expect((await asg.agencyStaff(db, u.ql01, other.code)).map((s) => s.name)).toEqual(["Kho ĐL01", "Kho ĐL01 B"]);
    expect((await dash.notifications(db, b)).items.some((i) => i.kind === "assigned" && i.subject === other.code)).toBe(true);
    const log = (await db.query<{ detail: { from: number | null; to: number } }>("select detail from audit_log where action = 'c.order.assigned' and outcome = 'success'")).rows;
    expect(log).toEqual([{ detail: { from: null, to: b.id, toName: "Kho ĐL01 B" } }]);

    await asg.assignOrder(db, u.ql01, other.code, null); // back to the person who received it
    expect((await co.listOrders(db, u.kho01)).map((o) => o.code).sort()).toEqual([mine.code, other.code].sort());
  });
});

describe("B5: wrong receive codes and links are rate limited", () => {
  let t = Date.parse("2026-11-18T08:00:00Z");
  const advance = (minutes: number) => { t += minutes * 60000; };

  test("5 wrong receive codes lock the order 15 minutes and notify the agency; the 6th try is refused even if correct; works after the lock", async () => {
    t = Date.parse("2026-11-18T08:00:00Z");
    setClock(() => new Date(t));
    const o = await declaredOrder();
    for (let i = 0; i < 5; i++) {
      await expect(lim.pickupWithLimit(db, u.tx01, o.code, "000000", o.parcels)).rejects.toThrow(/Mã nhận hàng không đúng|tạm khóa/);
    }
    expect((await dash.notifications(db, u.ql01)).items.filter((i) => i.kind === "pickup_locked" && i.subject === o.code)).toHaveLength(1);
    await expect(lim.pickupWithLimit(db, u.tx01, o.code, o.pin, o.parcels)).rejects.toThrow(/tạm khóa/);
    advance(14);
    await expect(lim.pickupWithLimit(db, u.tx01, o.code, o.pin, o.parcels)).rejects.toThrow(/tạm khóa/);
    advance(2);
    const r = await lim.pickupWithLimit(db, u.tx01, o.code, o.pin, o.parcels);
    expect(r.received).toBe(1);
    expect((await db.query("select 1 from audit_log where action = 'c.handover.pickup' and outcome = 'failure' and detail->>'reason' = 'locked'")).rows.length).toBe(2);
  });

  test("a correct code resets the count; another order is not affected by the lock", async () => {
    t = Date.parse("2026-11-18T08:00:00Z");
    setClock(() => new Date(t));
    const a = await declaredOrder();
    const b = await declaredOrder();
    for (let i = 0; i < 5; i++) await expect(lim.pickupWithLimit(db, u.tx01, a.code, "111111", a.parcels)).rejects.toThrow();
    await lim.pickupWithLimit(db, u.tx01, b.code, b.pin, b.parcels);
    const c = await declaredOrder();
    for (let i = 0; i < 4; i++) await expect(lim.pickupWithLimit(db, u.tx01, c.code, "111111", c.parcels)).rejects.toThrow(/không đúng/);
    await lim.pickupWithLimit(db, u.tx01, c.code, c.pin, c.parcels);
  });

  test("5 wrong links from one client lock that client 15 minutes, even for a valid link; others are not affected", async () => {
    t = Date.parse("2026-11-18T08:00:00Z");
    setClock(() => new Date(t));
    const o = await declaredOrder();
    for (let i = 0; i < 5; i++) expect(await lim.linkGate(db, `wrong-${i}`, "1.2.3.4")).toEqual({ status: "invalid" });
    expect(await lim.linkGate(db, o.token, "1.2.3.4")).toEqual({ status: "locked", minutes: 15 });
    expect(await lim.linkGate(db, o.token, "5.6.7.8")).toEqual({ status: "ok", code: o.code });
    advance(16);
    expect(await lim.linkGate(db, o.token, "1.2.3.4")).toEqual({ status: "ok", code: o.code });
  });
});
