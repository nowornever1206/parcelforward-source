import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";
import { ServiceError } from "@/server/audit";
import { fromPglite, fromPool, type Db } from "@/server/db";

// ZAP scan 2026-12-06: a "%00" in a filter or code reached Postgres, which cannot hold \0 in text, and the page
// answered 500. Both engines must refuse it as bad input (ServiceError), in a lone statement and in a transaction.
let lite: PGlite;
let server: PGLiteSocketServer;
let viaPg: Db;

beforeAll(async () => {
  lite = await PGlite.create();
  server = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1" });
  await server.start();
  viaPg = fromPool(new pg.Pool({ connectionString: `postgres://postgres@${server.getServerConn()}/postgres`, max: 1 }));
}, 60_000);

afterAll(async () => {
  await viaPg?.close();
  await server?.stop();
  await lite?.close();
});

describe("a NUL character in a value is bad input, not a crash", () => {
  test.each([
    ["pglite", () => fromPglite(lite)],
    ["pg", () => viaPg],
  ])("%s", async (_name, db) => {
    const d = db();
    const nul = "\0<SCRIPT>ALERT(1);</SCRIPT>";
    await expect(d.query("select $1::text as v", [nul])).rejects.toBeInstanceOf(ServiceError);
    await expect(d.query("select $1::text[] as v", [["ok", nul]])).rejects.toBeInstanceOf(ServiceError);
    await expect(d.transaction((tx) => tx.query("select $1::text as v", [nul]))).rejects.toBeInstanceOf(ServiceError);
    expect((await d.query<{ v: string }>("select $1::text as v", ["bình thường"])).rows[0].v).toBe("bình thường");
  });
});
