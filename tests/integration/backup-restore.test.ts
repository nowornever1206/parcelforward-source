// @vitest-environment node
import { beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@/server/db";
import { login } from "@/server/auth";
import { createDraft } from "@/server/c/orders";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { backupDatabase, decryptFile, encryptFile, isEncryptedBackup, newBackupKeyPair, pruneBackups, readPublicKey, restoreBackup } from "@/server/backup";

// D3: nightly backup of the live PGlite database and a real restore into a fresh folder.

const PW = "demo-test-password-123";

describe("D3 backup and restore", () => {
  test("backup of a live DB restores into a fresh folder: order counts match and login works", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backup-"));
    try {
      const db = await openDatabase(join(dir, "pg"), { SEED_DEMO_PASSWORD: PW });
      const route = (await db.query<{ id: number }>("select id from routes limit 1")).rows[0];
      expect(route).toBeTruthy();
      const ql01 = (await login(db, "ql01@demo.test", PW)).user;
      for (let i = 0; i < 3; i++) await createDraft(db, ql01, { senderPhone: `090000000${i}`, routeId: Number(route.id) });
      const before = (await db.query<{ n: number }>("select count(*)::int as n from c_orders")).rows[0].n;
      expect(before).toBe(3);
      const users = (await db.query<{ n: number }>("select count(*)::int as n from staff_users")).rows[0].n;

      const backups = join(dir, "backups");
      const file = await backupDatabase(db.pglite!, backups, { keep: 14, now: new Date("2026-11-18T02:30:00Z") });
      expect(file).toMatch(/pg-20261118-023000\.tar\.gz$/);
      await db.close();

      const target = join(dir, "restored");
      await restoreBackup(file, target);
      await expect(restoreBackup(file, target)).rejects.toThrow(/không trống|not empty/);

      const r = await openDatabase(target, {});
      try {
        expect((await r.query<{ n: number }>("select count(*)::int as n from c_orders")).rows[0].n).toBe(before);
        expect((await r.query<{ n: number }>("select count(*)::int as n from staff_users")).rows[0].n).toBe(users);
        expect((await login(r, "owner@demo.test", PW)).user.role).toBe("admin");
      } finally { await r.close(); }
      expect(existsSync(join(target, "postmaster.pid"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120000);

  test("keeps only the newest N backups and ignores other files", () => {
    const dir = mkdtempSync(join(tmpdir(), "prune-"));
    try {
      for (let d = 1; d <= 16; d++) writeFileSync(join(dir, `pg-202611${String(d).padStart(2, "0")}-023000.tar.gz`), "x");
      writeFileSync(join(dir, "ghi-chu.txt"), "giữ");
      pruneBackups(dir, 14);
      const left = readdirSync(dir).sort();
      expect(left).toHaveLength(15);
      expect(left).toContain("ghi-chu.txt");
      expect(left).not.toContain("pg-20261101-023000.tar.gz");
      expect(left).not.toContain("pg-20261102-023000.tar.gz");
      expect(left).toContain("pg-20261116-023000.tar.gz");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// Security review 20/11/2026: backups locked with the owner's key; the server holds only the public key.
describe("locked backups (owner key)", () => {
  const PASS = "khoa-cua-ong-chu-2026";
  let keys: { publicKey: string; privateKey: string };
  beforeAll(() => { keys = newBackupKeyPair(PASS); }, 60000);

  test("the dump is written only in locked form; it restores with the key and passphrase, not without", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backup-enc-"));
    try {
      const db = await openDatabase(join(dir, "pg"), { SEED_DEMO_PASSWORD: PW });
      const ql01 = (await login(db, "ql01@demo.test", PW)).user;
      const route = (await db.query<{ id: number }>("select id from routes limit 1")).rows[0];
      await createDraft(db, ql01, { senderPhone: "0901234567", routeId: Number(route.id) });
      const pub = readPublicKey(Buffer.from(keys.publicKey).toString("base64"));
      const file = await backupDatabase(db.pglite!, join(dir, "backups"), { now: new Date("2026-11-20T02:30:00Z"), publicKey: pub });
      await db.close();
      expect(file).toMatch(/pg-20261120-023000.tar.gz.enc$/);
      expect(readdirSync(join(dir, "backups"))).toEqual(["pg-20261120-023000.tar.gz.enc"]); // no open copy on disk
      expect(isEncryptedBackup(file)).toBe(true);
      // The customer phone is not readable in the file (gzip alone would already hide it; the point is the key check below).
      expect(readFileSync(file).includes(Buffer.from("0901234567"))).toBe(false);

      await expect(restoreBackup(file, join(dir, "r0"))).rejects.toThrow(/cần khóa riêng/);
      await expect(restoreBackup(file, join(dir, "r1"), { privateKey: keys.privateKey, passphrase: "sai-mat-khau-khoa" })).rejects.toThrow(/Sai khóa/);
      const other = newBackupKeyPair("mot-khoa-khac-hoan-toan");
      await expect(restoreBackup(file, join(dir, "r2"), { privateKey: other.privateKey, passphrase: "mot-khoa-khac-hoan-toan" })).rejects.toThrow(/Sai khóa/);
      const tampered = join(dir, "tampered.enc");
      const buf = readFileSync(file); buf[buf.length - 40] ^= 1; writeFileSync(tampered, buf);
      await expect(restoreBackup(tampered, join(dir, "r3"), { privateKey: keys.privateKey, passphrase: PASS })).rejects.toThrow(/bị sửa/);

      const target = join(dir, "restored");
      await restoreBackup(file, target, { privateKey: keys.privateKey, passphrase: PASS });
      const r = await openDatabase(target, {});
      try {
        expect((await r.query<{ phone: string }>("select sender_phone as phone from c_orders")).rows.map((x) => x.phone)).toEqual(["0901234567"]);
      } finally { await r.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 180000);

  test("photo archives: streamed lock/unlock round trip, including an empty file; edits are refused", async () => {
    const dir = mkdtempSync(join(tmpdir(), "media-enc-"));
    try {
      for (const size of [0, 5, 3 * 1024 * 1024 + 7]) {
        const plain = randomBytes(size);
        writeFileSync(join(dir, "in"), plain);
        await encryptFile(join(dir, "in"), join(dir, "in.enc"), keys.publicKey);
        expect(isEncryptedBackup(join(dir, "in.enc"))).toBe(true);
        await decryptFile(join(dir, "in.enc"), join(dir, "out"), keys.privateKey, PASS);
        expect(readFileSync(join(dir, "out")).equals(plain)).toBe(true);
      }
      const buf = readFileSync(join(dir, "in.enc")); buf[buf.length - 100] ^= 1; writeFileSync(join(dir, "bad.enc"), buf);
      await expect(decryptFile(join(dir, "bad.enc"), join(dir, "bad"), keys.privateKey, PASS)).rejects.toThrow(/bị sửa/);
      expect(existsSync(join(dir, "bad"))).toBe(false); // nothing half-opened left behind
      expect(() => readPublicKey("not a key")).toThrow();
      expect(readPublicKey("")).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120000);
});
