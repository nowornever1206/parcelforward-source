// @vitest-environment node
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as lg from "@/server/c/ledger";
import * as dash from "@/server/c/dashboard";
import { refreshCodSettled } from "@/server/c/core";
import { compactEmbedded } from "@/server/c/retention";
import { vnToday } from "@/lib/format";

// Load simulation 20/11/2026: screens that read all history, report days cut by UTC, and the embedded
// database's missing automatic clean-up.
const PW = "demo-test-password-123";
let db: Db;
let owner: StaffActor, ql: StaffActor;
let routeId: number;

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  owner = (await login(db, "owner@demo.test", PW)).user;
  ql = (await login(db, "ql01@demo.test", PW)).user;
  routeId = (await dash.listRoutes(db)).find((r) => !r.international)!.id;
});

const declared = async (phone: string, cod = 500000) => {
  const { code, token } = await co.createDraft(db, ql, { senderPhone: phone, routeId });
  await co.declare(db, token, {
    senderName: "A", senderAddress: "B", receiverName: "C", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "D",
    deliveryMode: "door", payer: "receiver", codVnd: cod, parcels: 1, weightKg: 1, items: [{ name: "x", qty: 1 }], noProhibited: true, policyAccepted: true,
  });
  return code;
};
// Jump an order to "delivered" with its COD rows, as months of real work would have left it.
const deliveredWithCod = async (phone: string, paidToCustomer: boolean, daysAgo: number) => {
  const code = await declared(phone);
  const at = new Date(Date.now() - daysAgo * 864e5).toISOString();
  await db.query("update c_orders set status = 'delivered', delivered_at = $2, delivered_cod_vnd = 500000 where code = $1", [code, at]);
  await db.query("insert into c_ledger_cod (order_code, stage, amount_vnd, created_at) values ($1, 'collected', 500000, $2)", [code, at]);
  if (paidToCustomer) {
    for (const st of ["remitted_to_owner", "paid_to_agency", "paid_to_customer"]) await db.query("insert into c_ledger_cod (order_code, stage, amount_vnd, created_at) values ($1, $2, 500000, $3)", [code, st, at]);
  }
  await refreshCodSettled(db, code);
  await db.query("update c_orders set cod_settled_at = $2 where code = $1 and cod_settled_at is not null", [code, at]);
  return code;
};

describe("growth over months", () => {
  test("the COD book keeps money still moving (however old) and only the most recent settlements, not all history", async () => {
    const oldSettled = await deliveredWithCod("0911000001", true, 120);
    const recentSettled = await deliveredWithCod("0911000002", true, 3);
    const oldUnpaid = await deliveredWithCod("0911000003", false, 200); // never paid on: must stay visible (overdue)
    const moving = await declared("0911000004"); // not delivered yet
    expect((await lg.codBook(db, owner)).length).toBe(4); // with the real cap (200) everything fits
    const book = (await lg.codBook(db, owner, 1)).map((r) => r.code).sort(); // cap of 1 settled: the older one drops
    expect(book).toEqual([recentSettled, oldUnpaid, moving].sort());
    expect(book).not.toContain(oldSettled);
    expect((await lg.codBook(db, owner, 0)).find((r) => r.code === oldUnpaid)).toMatchObject({ atPartner: 500000, overdue: true });
  });

  test("COD becomes settled only when every đồng collected reached the customer", async () => {
    const code = await declared("0911000005");
    await db.query("update c_orders set status = 'delivered', delivered_at = now() where code = $1", [code]);
    await db.query("insert into c_ledger_cod (order_code, stage, amount_vnd) values ($1, 'collected', 500000)", [code]);
    await refreshCodSettled(db, code);
    const settledAt = async () => (await db.query<{ s: unknown }>("select cod_settled_at as s from c_orders where code = $1", [code])).rows[0].s;
    expect(await settledAt()).toBeNull();
    await lg.recordCod(db, owner, { orderCode: code, stage: "remitted_to_owner", amountVnd: 500000 });
    await lg.recordCod(db, owner, { orderCode: code, stage: "paid_to_agency", amountVnd: 500000 });
    expect(await settledAt()).toBeNull();
    await lg.recordCod(db, ql, { orderCode: code, stage: "paid_to_customer", amountVnd: 500000 });
    expect(await settledAt()).not.toBeNull();
  });

  test("agency balance covers all history while the page gets only the latest entries", async () => {
    const agencyId = ql.agencyId!;
    for (let i = 1; i <= 70; i++) await db.query("insert into c_ledger_agency (agency_id, kind, amount_vnd, note) values ($1, 'adjustment', $2, 'x')", [agencyId, i * 1000]);
    const l = (await lg.agencyLedger(db, owner)).find((a) => a.agencyId === agencyId)!;
    expect(l.balanceVnd).toBe((70 * 71 / 2) * 1000);
    expect(l.entries).toHaveLength(lg.AGENCY_ENTRIES);
    expect(l.entries.at(-1)!.amountVnd).toBe(70_000); // the newest, in order
  });

  test("report days are Vietnam days: 06:30 on the 21st in Vietnam counts on the 21st, not the 20th", async () => {
    const code = await declared("0911000006", 0);
    await db.query("update c_orders set created_at = '2026-11-20T23:30:00Z' where code = $1", [code]); // = 21/11 06:30 in Vietnam
    const created = async (from: string, to: string) => (await lg.periodReport(db, ql, from, to))[0].ordersCreated;
    expect(await created("2026-11-21", "2026-11-21")).toBe(1);
    expect(await created("2026-11-20", "2026-11-20")).toBe(0);
    expect(vnToday(new Date("2026-11-20T23:30:00Z"))).toBe("2026-11-21");
  });

  test("a whole phone number or order code is found exactly by owner; manager searches by order code only", async () => {
    const a = await declared("0912345001");
    await declared("0912345002");
    expect((await co.listOrders(db, owner, { search: "0912 345 001" })).map((o) => o.code)).toEqual([a]);
    expect((await co.listOrders(db, owner, { search: "12345" })).length).toBe(2);
    expect((await co.listOrders(db, ql, { search: a.toLowerCase() })).map((o) => o.code)).toEqual([a]);
    expect(await co.listOrders(db, ql, { search: "0912 345 001" })).toEqual([]);
  });

  test("the embedded database is vacuumed by the nightly run", async () => {
    expect(await compactEmbedded(db)).toBe(true);
  });
});
