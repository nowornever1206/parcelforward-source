// TEST_VIA_PG=1 npx vitest run: every in-memory test database is served over the PostgreSQL network
// protocol (pglite-socket) and the app talks to it with the `pg` client, exactly as on Vercel + Neon.
// Catches differences between the two engines (value types, transactions) without a Postgres install.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { fromPool, type Db } from "@/server/db";

if (process.env.TEST_VIA_PG === "1") {
  (globalThis as unknown as { __pfOpenMemory?: () => Promise<Db> }).__pfOpenMemory = async () => {
    const lite = await PGlite.create();
    const server = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1" });
    await server.start();
    // One connection: PGlite is single-session, so a pool of one keeps transactions isolated.
    const pool = new pg.Pool({ connectionString: `postgres://postgres@${server.getServerConn()}/postgres`, max: 1 });
    const db = fromPool(pool, async () => {
      await server.stop();
      await lite.close();
    });
    // pglite-socket quirk (real Postgres does not do this): after an SQL error it drops the connection, and
    // the next statement on it fails with ECONNRESET. Spend that dead connection on a ping after any error.
    const heal = () => pool.query("select 1").then(() => undefined, () => pool.query("select 1").then(() => undefined, () => undefined));
    const guard = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
      try {
        return await f(...a);
      } catch (err) {
        await heal();
        throw err;
      }
    };
    return { ...db, query: guard(db.query), exec: guard(db.exec), transaction: guard(db.transaction) } as Db;
  };
}
