// @vitest-environment node
import { describe, expect, test } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromPglite, migrate, openDatabase } from "@/server/db";
import { verifyPassword } from "@/server/crypto";

// D4: `npm run create-owner` end to end (stdin mode), on a real data folder.
// The result is checked from a separate process, like the real server starting after the command:
// re-opening a folder in this process after another process wrote to it reads a stale copy (PGlite).

const PW = "mat-khau-chu-rieng-123";
const CHECK = `
import { PGlite } from "@electric-sql/pglite";
import { verifyPassword } from "./src/server/crypto.ts";
const db = await PGlite.create(process.env.DATA_DIR);
const { rows } = await db.query("select role, password_hash from staff_users where email = $1", [process.env.EMAIL]);
const ok = rows[0] ? await verifyPassword(process.env.PW, rows[0].password_hash) : false;
await db.close();
console.log(JSON.stringify({ role: rows[0]?.role ?? null, ok }));
process.exit(0);`;
const check = (dataDir: string, email: string, pw: string) =>
  JSON.parse(spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=module", "-e", CHECK], { env: { ...process.env, DATA_DIR: dataDir, EMAIL: email, PW: pw }, encoding: "utf8", timeout: 40000 }).stdout);
const run = (dataDir: string, input: string, args: string[] = []) =>
  spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/create-owner.mjs", ...args], { input, env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8", timeout: 40000 });

describe("scripts/create-owner.mjs", () => {
  test("creates the owner, refuses while the folder is open, never prints the password", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owner-script-"));
    const dataDir = join(dir, "pg");
    try {
      await (await openDatabase(dataDir, {})).close();
      writeFileSync(join(dataDir, "postmaster.pid"), "1");
      const locked = run(dataDir, `a@b.vn\nChủ\n${PW}\n${PW}\n`);
      expect(locked.status).toBe(1);
      expect(locked.stderr).toMatch(/đang chạy/);
      rmSync(join(dataDir, "postmaster.pid"));

      const ok = run(dataDir, `a@b.vn\nChủ\n${PW}\n${PW}\n`);
      expect(ok.stderr).toBe("");
      expect(ok.status).toBe(0);
      expect(ok.stdout + ok.stderr).not.toContain(PW);

      const again = run(dataDir, `c@d.vn\nC\n${PW}\n${PW}\n`);
      expect(again.status).toBe(1);
      expect(again.stderr).toMatch(/đã có/);

      expect(check(dataDir, "a@b.vn", PW)).toEqual({ role: "admin", ok: true });
      expect(check(dataDir, "a@b.vn", "sai-mat-khau-123")).toEqual({ role: "admin", ok: false });
      expect(check(dataDir, "c@d.vn", PW)).toEqual({ role: null, ok: false });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60000);

  // Unit 11: on the VPS the script opens the Postgres server as the table owner (async spawn: the test's own
  // socket server must keep answering while the script runs).
  test("works against Postgres through DATABASE_URL_OWNER, never prints the password", async () => {
    const lite = await PGlite.create();
    await migrate(fromPglite(lite));
    const server = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1" });
    await server.start();
    try {
      const url = `postgres://postgres@${server.getServerConn()}/postgres`;
      const out = await new Promise<{ code: number | null; text: string }>((res) => {
        const c = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/create-owner.mjs"], { env: { ...process.env, DATA_DIR: "/nonexistent-pf-dir", DATABASE_URL_OWNER: url } });
        let text = "";
        c.stdout.on("data", (b: Buffer) => (text += b));
        c.stderr.on("data", (b: Buffer) => (text += b));
        c.on("close", (code) => res({ code, text }));
        c.stdin.end(`pg@b.vn
Chủ PG
${PW}
${PW}
`);
      });
      expect(out.text).not.toContain(PW);
      expect(out.code).toBe(0);
      const row = (await lite.query<{ role: string; password_hash: string }>("select role, password_hash from staff_users where email = 'pg@b.vn'")).rows[0];
      expect(row.role).toBe("admin");
      expect(await verifyPassword(PW, row.password_hash)).toBe(true);
    } finally {
      await server.stop();
      await lite.close();
    }
  }, 60000);
});
