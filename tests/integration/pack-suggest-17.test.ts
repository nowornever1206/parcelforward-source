// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { Actor, StaffActor } from "@/server/audit";
import * as st from "@/server/c/settings";
import { checkAnswer, suggestBoxes, type PackOrder, type PackRunner } from "@/server/c/packSuggest";

// Unit 17: the packing suggestion on a real PGlite database. The Rust program is replaced by a runner here,
// except in the last test, which runs the built program when it exists.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
const id: Record<string, number> = {};
let route = 0, otherRoute = 0;

type Sent = { maxGrams: number; orders: PackOrder[] };
/** A runner that records what it was sent and answers with one box per order (legal while no order is too heavy). */
function recorder() {
  const sent: Sent[] = [];
  const run: PackRunner = async (input) => {
    const req = JSON.parse(input) as Sent;
    sent.push(req);
    return JSON.stringify({ boxes: req.orders.map((o) => ({ grams: o.grams, overweight: false, items: [{ code: o.code, parcels: o.parcels }] })) });
  };
  return { sent, run };
}

async function order(code: string, agency: number, routeId: number, parcels: number, kg: number | null, opts: { status?: string; pic?: number } = {}) {
  await db.query(
    `insert into c_orders (code, origin_agency_id, agency_id, route_id, link_token_hash, link_expires_at, pickup_code, sender_name, sender_phone, sender_phone_norm, receiver_phone, created_by, pic_user_id, status, declared_at, declared_parcels, checked_parcels, checked_weight_kg)
     values ($1, $2, $2, $3, $4, now() + interval '7 days', '1234', 'Người Gửi Bí Mật', '0911222333', '0911222333', '0900000000', $5, $6, $7, now(), $8, $8, $9)`,
    [code, agency, routeId, `hash-${code}`, agency === id["01"] ? id.ql01 : id.ql02, opts.pic ?? null, opts.status ?? "checked", parcels, kg],
  );
}

beforeAll(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  const ids = async (sql: string) => (await db.query<{ k: string; id: number }>(sql)).rows.forEach((r) => (id[r.k] = Number(r.id)));
  await ids("select code as k, id from agencies");
  await ids("select split_part(email, '@', 1) as k, id from staff_users");
  const routes = (await db.query<{ id: number }>("select id from routes where active order by id")).rows.map((r) => Number(r.id));
  [route, otherRoute] = routes;
  expect(otherRoute).toBeGreaterThan(0);

  await order("PK01-AAAA-X", id["01"], route, 2, 10, { pic: id.kho01 });   // kho01's own order
  await order("PK01-BBBB-X", id["01"], route, 3, 12);                      // partly boxed below: 2 parcels left
  await order("PK01-CCCC-X", id["01"], route, 1, null);                    // checked but no weight
  await order("PK01-DDDD-X", id["01"], route, 1, 5, { status: "blocked" }); // blocked: never suggested
  await order("PK01-EEEE-X", id["01"], otherRoute, 1, 7);                  // another route
  await order("PK02-ZZZZ-X", id["02"], route, 4, 20);                      // another agency
  await db.query("insert into c_boxes (code, ext_code, agency_id, route_id, created_by) values ('B-PK01', 'BX-PK01', $1, $2, $3)", [id["01"], route, id.kho01]);
  await db.query("insert into c_box_items (box_code, order_code, parcels) values ('B-PK01', 'PK01-BBBB-X', 1)");
});

afterAll(async () => { await db.close(); });

describe("what is sent and to whom", () => {
  test("a manager gets the open parcels of their own agency and route, as numbers only", async () => {
    const r = recorder();
    const out = await suggestBoxes(db, u.ql01, route, r.run);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0].maxGrams).toBe(30000);
    expect(r.sent[0].orders).toEqual([
      { code: "PK01-AAAA-X", parcels: 2, grams: 10000 },
      { code: "PK01-BBBB-X", parcels: 2, grams: 8000 }, // 3 parcels, 12 kg, one already in a box
    ]);
    // Nothing but codes and numbers leaves the app: no name, phone or agency.
    expect(JSON.stringify(r.sent[0])).not.toMatch(/Bí Mật|0911222333|agency/i);
    expect(out).toEqual({ maxKg: 30, noWeight: 1, boxes: [
      { kg: 10, overweight: false, items: [{ code: "PK01-AAAA-X", parcels: 2 }] },
      { kg: 8, overweight: false, items: [{ code: "PK01-BBBB-X", parcels: 2 }] },
    ] });
  });

  test("another agency's manager gets only their own orders", async () => {
    const r = recorder();
    await suggestBoxes(db, u.ql02, route, r.run);
    expect(r.sent[0].orders.map((o) => o.code)).toEqual(["PK02-ZZZZ-X"]);
  });

  test("warehouse staff get only the orders they are responsible for", async () => {
    const r = recorder();
    await suggestBoxes(db, u.kho01, route, r.run);
    expect(r.sent[0].orders.map((o) => o.code)).toEqual(["PK01-AAAA-X"]);
  });

  test("the owner's weight limit is used", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_box_max_kg: "12" });
    const r = recorder();
    expect((await suggestBoxes(db, u.ql01, route, r.run)).maxKg).toBe(12);
    expect(r.sent[0].maxGrams).toBe(12000);
    await st.saveConsolidationSettings(db, u.owner, { c_box_max_kg: "30" });
  });

  test("no waiting orders: empty answer and the program is not started", async () => {
    const r = recorder();
    await db.query("update c_orders set status = 'in_trip' where code = 'PK02-ZZZZ-X'");
    expect(await suggestBoxes(db, u.ql02, route, r.run)).toEqual({ maxKg: 30, boxes: [], noWeight: 0 });
    expect(r.sent).toHaveLength(0);
    await db.query("update c_orders set status = 'checked' where code = 'PK02-ZZZZ-X'");
  });
});

describe("who may not ask", () => {
  test("driver, partner, owner and a customer are refused; a bad route is refused", async () => {
    const r = recorder();
    const customer: Actor = { type: "customer", orderCode: "PK01-AAAA-X", method: "link" };
    for (const actor of [u.tx01, u.doitac, u.owner, customer]) {
      await expect(suggestBoxes(db, actor, route, r.run)).rejects.toThrow(/quyền/);
    }
    await expect(suggestBoxes(db, u.ql01, 0, r.run)).rejects.toThrow(/Tuyến/);
    await expect(suggestBoxes(db, u.ql01, 1.5, r.run)).rejects.toThrow(/Tuyến/);
    expect(r.sent).toHaveLength(0);
  });
});

describe("a program that fails or lies never reaches the screen", () => {
  const orders: PackOrder[] = [{ code: "A", parcels: 2, grams: 10000 }, { code: "B", parcels: 1, grams: 45000 }];
  const box = (grams: number, overweight: boolean, items: [string, number][]) => ({ grams, overweight, items: items.map(([code, parcels]) => ({ code, parcels })) });
  const good = [box(10000, false, [["A", 2]]), box(45000, true, [["B", 1]])];

  test("checkAnswer accepts a complete legal packing", () => {
    expect(checkAnswer(orders, 30000, JSON.stringify({ boxes: good }))).toEqual([
      { kg: 10, overweight: false, items: [{ code: "A", parcels: 2 }] },
      { kg: 45, overweight: true, items: [{ code: "B", parcels: 1 }] },
    ]);
  });

  test.each([
    ["not JSON", "packed!"],
    ["no boxes", JSON.stringify({})],
    ["a lost parcel", JSON.stringify({ boxes: [box(5000, false, [["A", 1]]), good[1]] })],
    ["a parcel placed twice", JSON.stringify({ boxes: [...good, box(5000, false, [["A", 1]])] })],
    ["an unknown code", JSON.stringify({ boxes: [...good, box(1000, false, [["Z", 1]])] })],
    ["a missing order", JSON.stringify({ boxes: [good[0]] })],
    ["a box over the limit, not flagged", JSON.stringify({ boxes: [good[0], box(45000, false, [["B", 1]])] })],
    ["a flagged box that holds more than one parcel", JSON.stringify({ boxes: [box(55000, true, [["A", 2], ["B", 1]])] })],
    ["a flagged box that is not over the limit", JSON.stringify({ boxes: [box(10000, true, [["A", 2]]), good[1]] })],
    ["weights that do not add up", JSON.stringify({ boxes: [box(9000, false, [["A", 2]]), good[1]] })],
    ["a fraction of a parcel", JSON.stringify({ boxes: [box(10000, false, [["A", 1.5]]), good[1]] })],
    ["an empty box", JSON.stringify({ boxes: [...good, box(1, false, [])] })],
  ])("checkAnswer refuses %s", (_name, raw) => {
    expect(checkAnswer(orders, 30000, raw)).toBeNull();
  });

  test.each<[string, PackRunner]>([
    ["is missing or times out", async () => { throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }); }],
    ["prints rubbish", async () => "<html>"],
    ["drops an order", async () => JSON.stringify({ boxes: [] })],
  ])("when the program %s the user gets one calm message", async (_name, run) => {
    await expect(suggestBoxes(db, u.ql01, route, run)).rejects.toThrow(/Chưa gợi ý được/);
  });

  test("a suggestion writes nothing", async () => {
    const count = async () => (await db.query<{ n: number }>("select (select count(*) from c_boxes) + (select count(*) from c_box_items) + (select count(*) from audit_log) as n")).rows[0].n;
    const before = await count();
    await suggestBoxes(db, u.ql01, route, recorder().run);
    expect(await count()).toEqual(before);
  });
});

const bin = join(process.cwd(), "packer", "target", "release", process.platform === "win32" ? "packer.exe" : "packer");
describe.skipIf(!existsSync(bin))("with the real Rust program", () => {
  test("an order heavier than the limit is split and every parcel is placed", async () => {
    await order("PK01-HEAV-X", id["01"], route, 40, 400);
    const out = await suggestBoxes(db, u.ql01, route);
    // 40 parcels of 10 kg at 30 kg: 14 boxes (13 of 3, 1 of 1). AAAA (10 kg) and BBBB (8 kg) share boxes with room.
    const heavy = out.boxes.flatMap((b) => b.items).filter((i) => i.code === "PK01-HEAV-X");
    expect(heavy.reduce((t, i) => t + i.parcels, 0)).toBe(40);
    expect(out.boxes.every((b) => b.kg <= 30 && !b.overweight)).toBe(true);
    expect(out.boxes).toHaveLength(14);
  });
});
