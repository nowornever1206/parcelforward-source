// @vitest-environment node
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupPgDump, decryptBuffer, newBackupKeyPair, pgEnvFromUrl } from "@/server/backup";

// Unit 11: nightly pg_dump of the VPS Postgres, locked with the owner's key, pruned like the PGlite archives.
// A fake pg_dump (node printing its libpq env) stands in for the real one: no Postgres on this machine.
const PASS = "mat-khau-khoa-thu-123";
const URL_ = "postgres://pf_owner:p%40ss-w0rd@127.0.0.1:5433/parcelforward";
const FAKE = [process.execPath, "-e", "process.stdout.write('PGDMP|' + [process.env.PGUSER, process.env.PGPASSWORD, process.env.PGHOST, process.env.PGPORT, process.env.PGDATABASE].join('|'))"];
let keys: { publicKey: string; privateKey: string };
let dir: string;
beforeAll(() => { keys = newBackupKeyPair(PASS); }, 30_000);
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("pg_dump backup", () => {
  test("libpq env from the URL (password never on the command line)", () => {
    expect(pgEnvFromUrl(URL_)).toEqual({ PGHOST: "127.0.0.1", PGPORT: "5433", PGDATABASE: "parcelforward", PGUSER: "pf_owner", PGPASSWORD: "p@ss-w0rd" });
    expect(() => pgEnvFromUrl("mysql://x@y/z")).toThrow();
  });

  test("locked archive, 0600, plain dump never written, newest kept", async () => {
    dir = mkdtempSync(join(tmpdir(), "pf-pgdump-"));
    writeFileSync(join(dir, "pg-20260101-000000.dump.enc"), "old");
    writeFileSync(join(dir, "pg-20260102-000000.tar.gz.enc"), "older pglite");
    writeFileSync(join(dir, "pg-20260103-000000.dump.enc.part"), "half");
    const file = await backupPgDump(URL_, dir, { keep: 2, now: new Date("2026-12-05T20:15:00Z"), publicKey: keys.publicKey, command: FAKE });
    expect(file.endsWith("pg-20261205-201500.dump.enc")).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["pg-20260102-000000.tar.gz.enc", "pg-20261205-201500.dump.enc"]);
    const plain = decryptBuffer(readFileSync(file), keys.privateKey, PASS).toString();
    expect(plain).toBe("PGDMP|pf_owner|p@ss-w0rd|127.0.0.1|5433|parcelforward");
    expect(readFileSync(file).includes(Buffer.from("PGDMP"))).toBe(false);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("a failing pg_dump leaves no file and says why", async () => {
    dir = mkdtempSync(join(tmpdir(), "pf-pgdump-"));
    const fail = [process.execPath, "-e", "process.stdout.write('PGDMP partial'); process.stderr.write('connection refused'); process.exit(1)"];
    await expect(backupPgDump(URL_, dir, { publicKey: keys.publicKey, command: fail })).rejects.toThrow(/pg_dump lỗi \(mã 1\): connection refused/);
    await expect(backupPgDump(URL_, dir, { command: ["pf-no-such-pg-dump"] })).rejects.toThrow();
    await expect(backupPgDump(URL_, dir, { publicKey: keys.publicKey, command: [process.execPath, "-e", "process.stdout.write('not a dump')"] })).rejects.toThrow(/không ghi ra bản sao lưu hợp lệ/);
    expect(readdirSync(dir)).toEqual([]);
  });
});
