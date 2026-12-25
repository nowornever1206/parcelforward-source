// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import { hashPassword, sha256 } from "@/server/crypto";
import { createOwner, dataDirLocked, OWNER_MIN_LENGTH, resetOwner } from "@/server/owner";

// D4: first system-owner account, created by the customer with their own password.

const PW = "chu-he-thong-mat-khau-1";
let db: Db;

beforeEach(async () => { db = await openDatabase(undefined, {}); });
afterEach(async () => { await db.close(); });

describe("createOwner", () => {
  test("creates an admin whose password works, stored only as a scrypt hash", async () => {
    const r = await createOwner(db, { email: " Chu@Vi-Du.VN ", name: "Chủ", password: PW, confirm: PW }, hashPassword);
    expect(r.email).toBe("chu@vi-du.vn");
    const row = (await db.query<{ role: string; password_hash: string }>("select role, password_hash from staff_users where email = $1", ["chu@vi-du.vn"])).rows[0];
    expect(row.role).toBe("admin");
    expect(row.password_hash).toMatch(/^scrypt\$/);
    expect(row.password_hash).not.toContain(PW);
    expect((await login(db, "chu@vi-du.vn", PW)).user.role).toBe("admin");
  });

  test("rejects short, mismatched passwords and bad emails", async () => {
    const short = "x".repeat(OWNER_MIN_LENGTH - 1);
    await expect(createOwner(db, { email: "a@b.vn", name: "A", password: short, confirm: short }, hashPassword)).rejects.toThrow(/ít nhất/);
    await expect(createOwner(db, { email: "a@b.vn", name: "A", password: PW, confirm: PW + "x" }, hashPassword)).rejects.toThrow(/không khớp/);
    await expect(createOwner(db, { email: "khong-hop-le", name: "A", password: PW, confirm: PW }, hashPassword)).rejects.toThrow(/Email/);
    await expect(createOwner(db, { email: "a@b.vn", name: " ", password: PW, confirm: PW }, hashPassword)).rejects.toThrow(/Tên/);
  });

  test("refuses a second admin unless forceAdditional; never duplicates an email", async () => {
    await createOwner(db, { email: "a@b.vn", name: "A", password: PW, confirm: PW }, hashPassword);
    await expect(createOwner(db, { email: "c@d.vn", name: "C", password: PW, confirm: PW }, hashPassword)).rejects.toThrow(/đã có/);
    await createOwner(db, { email: "c@d.vn", name: "C", password: PW, confirm: PW, forceAdditional: true }, hashPassword);
    await expect(createOwner(db, { email: "A@b.vn", name: "A", password: PW, confirm: PW, forceAdditional: true }, hashPassword)).rejects.toThrow(/đã tồn tại/);
  });
});

describe("dataDirLocked", () => {
  test("true only when postmaster.pid exists (server running)", () => {
    const dir = mkdtempSync(join(tmpdir(), "owner-"));
    try {
      expect(dataDirLocked(dir)).toBe(false);
      writeFileSync(join(dir, "postmaster.pid"), "1");
      expect(dataDirLocked(dir)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("resetOwner (unit 10a: the only way to reset an owner)", () => {
  test("new password, two-step sign-in cleared, sessions ended, audited; only owner accounts", async () => {
    await createOwner(db, { email: "chu@vi-du.vn", name: "Chủ", password: PW, confirm: PW }, hashPassword);
    const { token } = await login(db, "chu@vi-du.vn", PW);
    await db.query("update staff_users set totp_secret = 'X', totp_enabled_at = now() where email = 'chu@vi-du.vn'");
    const NEW = "mat-khau-moi-cua-chu-1";
    const acctKey = `loginacct:${sha256("chu@vi-du.vn").slice(0, 32)}`; // per-account delay counter (accounts.ts)
    await db.query("insert into c_attempts (key, failures, updated_at) values ($1, 30, now())", [acctKey]);
    await expect(resetOwner(db, { email: "chu@vi-du.vn", password: NEW, confirm: "khac" }, hashPassword)).rejects.toThrow(/không khớp/);
    await resetOwner(db, { email: " Chu@Vi-Du.VN ", password: NEW, confirm: NEW }, hashPassword);
    const u = (await db.query<{ totp_secret: string | null }>("select totp_secret from staff_users where email = 'chu@vi-du.vn'")).rows[0];
    expect(u.totp_secret).toBeNull();
    expect((await db.query("select 1 from c_attempts where key = $1", [acctKey])).rows).toHaveLength(0);
    expect((await db.query("select 1 from sessions where token_hash is not null")).rows.length).toBe(0);
    expect(token).toBeTruthy();
    expect((await login(db, "chu@vi-du.vn", NEW)).user.role).toBe("admin");
    expect((await db.query("select 1 from audit_log where action = 'c.account.owner_reset'")).rows.length).toBe(1);
    await expect(resetOwner(db, { email: "khong-co@vi-du.vn", password: NEW, confirm: NEW }, hashPassword)).rejects.toThrow(/Không có tài khoản/);
  });
});
