// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { asActor, asCustomer, openDatabase, withContext, type Db, type DbContext } from "@/server/db";
import { RLS_TABLES } from "@/server/c/schema-rls-10b";
import * as orders from "@/server/orders";

// Unit 10b: the database itself refuses other agencies' rows (second layer behind the services).
// Every covered table gets agency-02 rows written as the owner connection; then each role reads with NO where clause.

let db: Db;
const id: Record<string, number> = {};
const LEGACY = ["orders", "items", "parcels", "media", "payments", "quotes", "incidents", "extra_items"];
const O2 = "RLS2-ORDR-X"; // agency 02's order
const O1 = "RLS1-ORDR-X"; // agency 01's order (for the positive checks)

beforeAll(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: "demo-test-password-123" });
  const ids = async (sql: string) => (await db.query<{ k: string; id: number }>(sql)).rows.forEach((r) => (id[r.k] = Number(r.id)));
  await ids("select code as k, id from agencies");
  await ids("select split_part(email, '@', 1) as k, id from staff_users");
  await ids("select code as k, id from routes");
  const q = (sql: string, p: unknown[] = []) => db.query(sql, p);
  const [a1, a2, r] = [id["01"], id["02"], id["HN-HCM"]];
  for (const [code, agency, mgr] of [[O1, a1, id.ql01], [O2, a2, id.ql02]] as const) {
    await q(`insert into c_customers (code, phone_norm, phone_display) values ($1, $2, $2)`, [`KH-${code.slice(0, 4)}`, `09${agency}0000000`.slice(0, 10)]);
    await q(`insert into c_orders (code, origin_agency_id, agency_id, route_id, link_token_hash, link_expires_at, pickup_code, sender_phone, sender_phone_norm, created_by, customer_id)
             values ($1, $2, $2, $3, $4, now() + interval '1 day', '1234', '0900', '0900', $5, (select id from c_customers where code = $6))`, [code, agency, r, `h-${code}`, mgr, `KH-${code.slice(0, 4)}`]);
    await q("insert into c_parcels (code, order_code, seq) values ($1 || '-P1', $1, 1)", [code]);
  }
  // Everything below belongs to agency 02 only. The trip is past loading: a LOADING trip is shared by design
  // (every agency loads its boxes on it; the trip row has no customer data).
  await q("insert into c_trips (code, route_id, driver_id, partner_id, created_by, status) values ('T-RLS2', $1, $2, $3, $4, 'handed')", [r, id.tx02, id.doitac, id.owner]);
  await q("insert into c_master_bags (code, ext_code, agency_id, route_id, created_by, trip_code) values ('G-RLS2', 'GX-RLS2', $1, $2, $3, 'T-RLS2')", [a2, r, id.kho02]);
  await q("insert into c_boxes (code, ext_code, agency_id, route_id, created_by, trip_code, bag_code, status) values ('B-RLS2', 'BX-RLS2', $1, $2, $3, 'T-RLS2', 'G-RLS2', 'in_trip')", [a2, r, id.kho02]);
  await q("insert into c_box_items (box_code, order_code, parcels) values ('B-RLS2', $1, 1)", [O2]);
  await q("insert into c_custody (subject, holder_kind, holder_user_id) values ($1, 'user', $2)", [`parcel:${O2}-P1`, id.kho02]);
  await q("insert into c_custody_moves (subject, from_kind, to_kind, to_user_id, reason) values ($1, 'customer', 'user', $2, 'test')", [`parcel:${O2}-P1`, id.kho02]);
  const h = (await db.query<{ id: number }>("insert into c_handovers (kind, agency_id, order_code, from_user_id, to_user_id, created_by) values ('driver_agency', $1, $2, $3, $4, $3) returning id", [a2, O2, id.tx02, id.kho02])).rows[0].id;
  await q("insert into c_handover_items (handover_id, subject) values ($1, $2)", [h, `parcel:${O2}-P1`]);
  await q("insert into c_media (id, owner, purpose, kind, file_name, mime, size_bytes, uploaded_by) values ('m-rls2', $1, 'declare', 'photo', 'a.jpg', 'image/jpeg', 1, $2)", [`order:${O2}`, id.kho02]);
  await q("insert into c_media_uploads (id, owner, ext) values ('u-rls2', $1, 'jpg')", [`order:${O2}`]);
  await q("insert into c_incidents (subject, agency_id, type, note, reported_by) values ($1, $2, 'damaged', 'x', $3)", [`box:B-RLS2`, a2, id.kho02]);
  await q("insert into c_notifications (agency_id, kind, message) values ($1, 'test', 'agency 02')", [a2]);
  await q("insert into c_notifications (user_id, kind, message) values ($1, 'test', 'user ql02')", [id.ql02]);
  await q("insert into c_ledger_agency (agency_id, kind, amount_vnd, recorded_by) values ($1, 'payment', 1000, $2)", [a2, id.ql02]);
  await q("insert into c_ledger_customer (order_code, agency_id, amount_vnd, method, recorded_by) values ($1, $2, 1000, 'cash', $3)", [O2, a2, id.ql02]);
  await q("insert into c_ledger_cod (order_code, stage, amount_vnd, recorded_by) values ($1, 'collected', 1000, $2)", [O2, id.tx02]);
  await q("insert into c_pii_history (ref, order_code, field, from_value, to_value) values ('p-rls2', $1, 'receiver_name', '\"a\"', '\"b\"')", [O2]);
  await q("insert into c_pii_pending (order_code, changes, reason, requested_by) values ($1, '[]', 'r', $2)", [O2, id.ql02]);
  await q("insert into c_link_devices (secret_hash, order_code, via) values ('d-rls2', $1, 'declare')", [O2]);
  await q("insert into c_client_ops (user_id, op_id, action) values ($1, 'op-rls2-0001', 'test')", [id.kho02]);
  await q("insert into sessions (token_hash, user_id, expires_at) values ('s-rls2', $1, now() + interval '1 hour')", [id.ql02]);
  await q("insert into c_push_subscriptions (endpoint, user_id, session_hash, p256dh, auth) values ('https://push.example/rls2', $1, 's-rls2', 'k', 'a')", [id.ql02]);
  await q("insert into audit_log (actor_type, actor_id, actor_label, order_code, action, outcome) values ('staff', $1, 'ql02', $2, 'test', 'success')", [id.ql02, O2]);
  // Legacy single-warehouse tables: owner / legacy staff only.
  const cat = (await db.query<{ id: number }>("select id from categories limit 1")).rows[0].id;
  const legacy = await orders.createOrder(db, {
    countryCode: "US", parcels: [{ kg: 1, l: 10, w: 10, h: 10 }], items: [{ name: "Áo", categoryId: cat, qty: 1, declaredValueVnd: 1000 }],
    sender: { name: "A", phone: "0912345678", email: "a@example.com", address: "x" }, recipient: { name: "B", phone: "+1 212 555 0100", email: "b@example.com", address: "y", postal: "1" }, acceptedTerms: true,
  });
  await q("insert into media (id, order_code, kind, step, file_name, mime, size_bytes, uploaded_by) values ('lm-rls', $1, 'photo', 'other', 'a.jpg', 'image/jpeg', 1, $2)", [legacy.code, id.owner]);
  await q("insert into payments (order_code, amount_vnd, method, kind, recorded_by) values ($1, 1000, 'cash', 'payment', $2)", [legacy.code, id.owner]);
  await q("insert into incidents (order_code, type, blocking, reason) values ($1, 'other', false, 'x')", [legacy.code]);
  await q("insert into extra_items (order_code, name, qty) values ($1, 'x', 1)", [legacy.code]);
}, 60_000);

afterAll(() => db?.close());

const staffCtx = (who: string, role: DbContext["role"], agency: string | null): DbContext => ({ role, agencyId: agency ? id[agency] : null, userId: id[who] });
const count = async (q: Db, t: string) => Number((await q.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0].n);
// Rows of a table that belong to agency 02 in the data above (everything except agency 01's order, parcel and customer).
async function agency02Rows(q: Db, t: string): Promise<number> {
  const only01: Record<string, string> = {
    c_orders: `select count(*)::int as n from c_orders where code <> '${O1}'`,
    c_parcels: `select count(*)::int as n from c_parcels where order_code <> '${O1}'`,
    c_customers: "select count(*)::int as n from c_customers where code <> 'KH-RLS1'",
  };
  return only01[t] ? Number((await q.query<{ n: number }>(only01[t])).rows[0].n) : count(q, t);
}

describe("covered tables (direct SQL, no WHERE)", () => {
  test("the owner connection sees agency 02's rows in every covered table (the data is there)", async () => {
    for (const t of RLS_TABLES) expect(await count(db, t), t).toBeGreaterThan(0);
  });

  test("manager of agency 01: zero agency-02 rows in every covered table", async () => {
    const m1 = withContext(db, staffCtx("ql01", "manager", "01"));
    for (const t of RLS_TABLES) {
      // c_customers is shared across agencies by design (one row per phone; see the spec): skip only that one.
      if (t === "c_customers") continue;
      expect(await agency02Rows(m1, t), t).toBe(0);
    }
    expect(await count(m1, "c_orders")).toBe(1); // its own order still shows
  });

  test("staff and driver of agency 01: zero agency-02 rows; manager 02 sees its own", async () => {
    for (const ctx of [staffCtx("kho01", "staff", "01"), staffCtx("tx01", "driver", "01")]) {
      const s = withContext(db, ctx);
      for (const t of RLS_TABLES) if (t !== "c_customers") expect(await agency02Rows(s, t), `${ctx.role} ${t}`).toBe(0);
    }
    const m2 = withContext(db, staffCtx("ql02", "manager", "02"));
    for (const t of RLS_TABLES) if (!LEGACY.includes(t) && !["c_client_ops"].includes(t)) expect(await agency02Rows(m2, t), t).toBeGreaterThan(0);
  });

  test("no role (what the app's getDb() hands out) sees nothing; the owner role sees all", async () => {
    const none = withContext(db, { role: "none" });
    for (const t of RLS_TABLES) expect(await count(none, t), t).toBe(0);
    const owner = asActor(db, { type: "staff", id: id.owner, role: "admin", agencyId: null });
    for (const t of RLS_TABLES) expect(await count(owner, t), t).toBeGreaterThan(0);
  });

  test("partner sees only its trip's box and order; driver 02 the trip it drives", async () => {
    const p = withContext(db, staffCtx("doitac", "partner", null));
    expect((await p.query<{ code: string }>("select code from c_boxes")).rows.map((r) => r.code)).toEqual(["B-RLS2"]);
    expect((await p.query<{ code: string }>("select code from c_orders")).rows.map((r) => r.code)).toEqual([O2]);
    expect(await count(p, "c_ledger_agency")).toBe(0);
    expect(await count(p, "c_notifications")).toBe(0);
    const xegom = withContext(db, staffCtx("xegom", "driver", null));
    expect(await count(xegom, "c_boxes")).toBe(0);
    expect(await count(xegom, "c_orders")).toBe(0);
  });

  test("a customer link sees only its own order and children", async () => {
    const c = asCustomer(db, O2);
    expect((await c.query<{ code: string }>("select code from c_orders")).rows.map((r) => r.code)).toEqual([O2]);
    expect(await count(c, "c_parcels")).toBe(1);
    expect(await count(c, "c_ledger_agency")).toBe(0);
    expect(await count(asCustomer(db, "not a code"), "c_orders")).toBe(0);
  });

  test("writes: a manager cannot update or delete another agency's rows", async () => {
    const m1 = withContext(db, staffCtx("ql01", "manager", "01"));
    await m1.query("update c_orders set block_reason = 'x' where code = $1", [O2]);
    await m1.query("delete from c_notifications where agency_id = $1", [id["02"]]);
    expect((await db.query<{ block_reason: string | null }>("select block_reason from c_orders where code = $1", [O2])).rows[0].block_reason).toBeNull();
    expect(await count(db, "c_notifications")).toBe(2);
    // No role at all: inserts are refused too (only audit rows, e.g. failed logins, may be written).
    const none = withContext(db, { role: "none" });
    await expect(none.query("insert into c_notifications (kind, message) values ('x', 'y')")).rejects.toThrow(/row-level security/);
  });

  test("migration 027: price lists per agency; ledger and box writes cannot land in another agency", async () => {
    const [a1, a2, r] = [id["01"], id["02"], id["HN-HCM"]];
    await db.query("insert into c_agency_rates (agency_id, route_id, rate_per_kg_vnd) values ($1, $3, 10000), ($2, $3, 20000) on conflict do nothing", [a1, a2, r]);
    const m1 = withContext(db, staffCtx("ql01", "manager", "01"));
    expect((await m1.query<{ agency_id: number }>("select agency_id from c_agency_rates")).rows.map((x) => Number(x.agency_id))).toEqual([a1]);
    await expect(m1.query("insert into c_agency_rates (agency_id, route_id, rate_per_kg_vnd) values ($1, $2, 1) on conflict (agency_id, route_id) do update set rate_per_kg_vnd = 1", [a2, r])).rejects.toThrow(/row-level security/);
    await expect(withContext(db, staffCtx("kho01", "staff", "01")).query("update c_agency_rates set rate_per_kg_vnd = 1 where agency_id = $1", [a1])).resolves.toBeTruthy();
    expect(Number((await db.query<{ v: number }>("select rate_per_kg_vnd as v from c_agency_rates where agency_id = $1", [a1])).rows[0].v)).toBe(10000); // staff cannot change prices
    expect((await asCustomer(db, O2).query<{ agency_id: number }>("select agency_id from c_agency_rates")).rows.map((x) => Number(x.agency_id))).toEqual([a2]);
    await expect(m1.query("insert into c_ledger_customer (order_code, agency_id, amount_vnd, method, recorded_by) values ($1, $2, 1, 'cash', $3)", [O1, a2, id.ql01])).rejects.toThrow(/row-level security/);
    const m2 = withContext(db, staffCtx("ql02", "manager", "02"));
    await expect(m2.query("update c_boxes set agency_id = $1 where code = 'B-RLS2'", [a1])).rejects.toThrow(/row-level security/);
    await expect(m2.query("update c_boxes set status = status where code = 'B-RLS2'")).resolves.toBeTruthy();
  });

  test("migration 028: an order cannot be moved wholly to another agency; only managers write customer payments", async () => {
    const m1 = withContext(db, staffCtx("ql01", "manager", "01"));
    await expect(m1.query("update c_orders set agency_id = $2, origin_agency_id = $2 where code = $1", [O1, id["02"]])).rejects.toThrow(/origin_agency_id cannot change/);
    await expect(m1.query("update c_orders set agency_id = $2 where code = $1", [O1, id["02"]])).resolves.toBeTruthy(); // a transfer keeps the origin
    const m2 = withContext(db, staffCtx("ql02", "manager", "02"));
    await expect(m2.query("select pf_move_order($1, $2)", [O1, id["01"]])).resolves.toBeTruthy(); // the receiving manager transfers on
    await expect(withContext(db, staffCtx("kho01", "staff", "01")).query("select pf_move_order($1, $2)", [O1, id["02"]])).rejects.toThrow(/transfer not allowed/);
    await expect(m2.query("select pf_move_order($1, $2)", [O1, id["02"]])).rejects.toThrow(/transfer not allowed/); // no longer its order
    const d1 = withContext(db, staffCtx("tx01", "driver", "01"));
    await expect(d1.query("insert into c_ledger_customer (order_code, agency_id, amount_vnd, method, recorded_by) values ($1, $2, 1, 'cash', $3)", [O1, id["01"], id.tx01])).rejects.toThrow(/row-level security/);
  });
});

