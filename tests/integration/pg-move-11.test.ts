// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { fromPglite, fromPool, migrate, openDatabase, seedBaseline, type Db } from "@/server/db";
import { copyDatabase, drillSummary, tablesInFkOrder } from "@/server/pgMove";

// Unit 11: moving an existing install's data (PGlite or Supabase) into the VPS Postgres. The target is a fresh
// database the app has started on once (migrated + baseline seed), reached over the Postgres protocol like the VPS.
let src: Db, dst: Db, lite: PGlite, server: PGLiteSocketServer;
const O = "MOVE-0001-C";

beforeAll(async () => {
  src = await openDatabase(undefined, { SEED_DEMO_PASSWORD: "demo-test-password-123" });
  const one = async (sql: string, p: unknown[] = []) => (await src.query<{ id: number }>(sql, p)).rows[0]?.id;
  const agency = await one("select id from agencies where code = '01'");
  const route = await one("select id from routes limit 1");
  const mgr = await one("select id from staff_users where email = 'ql01@demo.test'");
  await src.query("insert into c_customers (code, phone_norm, phone_display) values ('KH-MOVE', '0901234567', '0901 234 567')");
  await src.query(
    `insert into c_orders (code, origin_agency_id, agency_id, route_id, link_token_hash, link_expires_at, pickup_code, sender_phone, sender_phone_norm, created_by, customer_id)
     values ($1, $2, $2, $3, 'h-move', now() + interval '1 day', '1234', '0900', '0900', $4, (select id from c_customers where code = 'KH-MOVE'))`,
    [O, agency, route, mgr],
  );
  await src.query("insert into c_parcels (code, order_code, seq) values ($1 || '-P1', $1, 1)", [O]);
  for (const reason of ["declare", "pickup"]) {
    await src.query("insert into c_custody_moves (subject, from_kind, to_kind, to_user_id, reason) values ($1, 'customer', 'user', $2, $3)", [`parcel:${O}-P1`, mgr, reason]);
  }
  await src.query("insert into audit_log (actor_type, actor_label, action, outcome, detail) values ('system', 'Hệ thống', 'test', 'success', $1)", [JSON.stringify({ list: [1, 2], note: "dấu 'nháy'" })]);

  lite = await PGlite.create();
  const fresh = fromPglite(lite);
  await migrate(fresh);
  await seedBaseline(fresh); // what the app's first start writes
  server = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1" });
  await server.start();
  dst = fromPool(new pg.Pool({ connectionString: `postgres://postgres@${server.getServerConn()}/postgres`, max: 1 }));
}, 60_000);

afterAll(async () => {
  await dst?.close();
  await server?.stop();
  await lite?.close();
  await src?.close();
});

describe("move data into the VPS Postgres", () => {
  test("foreign-key order puts parents first", async () => {
    const order = await tablesInFkOrder(src);
    for (const [parent, child] of [["agencies", "staff_users"], ["c_orders", "c_parcels"], ["c_handovers", "c_custody_moves"]]) {
      expect(order.indexOf(parent)).toBeLessThan(order.indexOf(child));
    }
  });

  test("copies every table, counts match, drill matches, ids continue, data not overwritten twice", async () => {
    const report = await copyDatabase(src, dst);
    expect(report.ok).toBe(true);
    expect(report.tables.find((t) => t.table === "staff_users")!.target).toBeGreaterThan(5);
    expect(await drillSummary(dst)).toEqual(await drillSummary(src));
    expect((await drillSummary(dst)).last).toEqual([{ code: O, moves: 2 }]);
    const detail = (await dst.query<{ detail: { list: number[]; note: string } }>("select detail from audit_log where action = 'test'")).rows[0].detail;
    expect(detail).toEqual({ list: [1, 2], note: "dấu 'nháy'" });
    const max = (await src.query<{ m: number }>("select max(id)::int as m from c_custody_moves")).rows[0].m;
    const next = (await dst.query<{ id: number }>("insert into c_custody_moves (subject, to_kind, reason) values ('parcel:x', 'customer', 'declare') returning id")).rows[0].id;
    expect(Number(next)).toBe(Number(max) + 1);
    await expect(copyDatabase(src, dst)).rejects.toThrow(/không ghi đè/);
  });
});
