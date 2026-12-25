// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterEach, describe, expect, test } from "vitest";
import { openPostgres, type Db } from "@/server/db";

// Vercel + Neon: every cold start calls openPostgres. The first one migrates under a lock; later ones must
// not wait on any lock (a lock stuck behind a connection pooler once hung every new instance for 300 s).
let lite: PGlite;
let server: PGLiteSocketServer;
const opened: Db[] = [];

afterEach(async () => {
  for (const d of opened.splice(0)) await d.close().catch(() => undefined);
  await server?.stop();
  await lite?.close();
});

describe("openPostgres", () => {
  test("first start migrates and seeds; a later start skips the lock even while another session holds it", async () => {
    lite = await PGlite.create();
    server = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1", maxConnections: 4 });
    await server.start();
    const url = `postgres://postgres@${server.getServerConn()}/postgres`;
    const env = { PG_POOL_MAX: "1", SEED_DEMO_PASSWORD: "demo-test-password-123" };

    const first = await openPostgres(url, env);
    opened.push(first);
    const n = (await first.query<{ n: number }>("select count(*)::int as n from schema_migrations")).rows[0].n;
    expect(n).toBeGreaterThan(5);
    expect((await first.query("select 1 from staff_users where email = 'owner@demo.test'")).rows.length).toBe(1);
    const lockFree = await first.query<{ ok: boolean }>("select pg_try_advisory_lock(727001) as ok");
    expect(lockFree.rows[0].ok).toBe(true); // the first start released its lock; hold it now on purpose

    const started = Date.now();
    const second = await openPostgres(url, env);
    opened.push(second);
    expect(Date.now() - started).toBeLessThan(5000); // did not wait for the lock held above
    expect((await second.query<{ n: number }>("select count(*)::int as n from c_orders")).rows[0].n).toBeGreaterThanOrEqual(0);
  });
});
