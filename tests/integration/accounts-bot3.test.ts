// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login, userForToken } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as acc from "@/server/c/accounts";
import * as dash from "@/server/c/dashboard";
import * as ts from "@/server/c/twostep";
import { totpAt, stepOf } from "@/server/totp";
import { setClock } from "@/server/clock";

// Accounts of the consolidation area (plan 04: H3.5) on a real PGlite database.

const PW = "demo-test-password-123";
const NEW_PW = "another-test-password-456";
let db: Db;
const u: Record<string, StaffActor> = {};

const idOf = async (email: string) => Number((await db.query<{ id: number }>("select id from staff_users where email = $1", [email])).rows[0].id);

let base = Date.now();
const advance = (minutes: number) => { base += minutes * 60000; setClock(() => new Date(base)); };

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "ql02", "doitac"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  base = Date.now();
  setClock(() => new Date(base));
});

afterEach(async () => {
  setClock(null);
  await db.close();
});

describe("H3.5: change own password", () => {
  test("needs the current password and at least 10 characters; revokes other sessions while keeping current device; works for partner too", async () => {
    const devA = await acc.loginWithLimit(db, "kho01@demo.test", PW);
    const devB = await acc.loginWithLimit(db, "kho01@demo.test", PW);
    expect(await userForToken(db, devA.token)).not.toBeNull();
    expect(await userForToken(db, devB.token)).not.toBeNull();

    await expect(acc.changeOwnPassword(db, u.kho01, "wrong-password-000", NEW_PW, devA.token)).rejects.toThrow(/hiện tại/);
    await expect(acc.changeOwnPassword(db, u.kho01, PW, "short", devA.token)).rejects.toThrow(/10 ký tự/);
    await expect(acc.changeOwnPassword(db, u.kho01, PW, "          ", devA.token)).rejects.toThrow(/10 ký tự/);
    await expect(acc.changeOwnPassword(db, u.kho01, PW, PW, devA.token)).rejects.toThrow(/phải khác/);

    await acc.changeOwnPassword(db, u.kho01, PW, NEW_PW, devA.token);
    // Current device stays logged in; other device is immediately signed out!
    expect(await userForToken(db, devA.token)).not.toBeNull();
    expect(await userForToken(db, devB.token)).toBeNull();

    await expect(acc.loginWithLimit(db, "kho01@demo.test", PW)).rejects.toThrow(/không đúng/);
    expect((await acc.loginWithLimit(db, "kho01@demo.test", NEW_PW)).user.id).toBe(u.kho01.id);
    expect((await db.query("select 1 from audit_log where action = 'c.account.password_changed' and outcome = 'success'")).rows).toHaveLength(1);

    // Partner role can also change its own password
    await acc.changeOwnPassword(db, u.doitac, PW, NEW_PW);
    expect((await acc.loginWithLimit(db, "doitac@demo.test", NEW_PW)).user.id).toBe(u.doitac.id);
  });

  test("5 wrong current passwords temporarily lock changeOwnPassword; disableTotp is rate-limited and refuses replayed codes", async () => {
    for (let i = 0; i < 4; i++) {
      await expect(acc.changeOwnPassword(db, u.ql01, "wrong-pw-0000", NEW_PW)).rejects.toThrow(/không đúng/);
    }
    await expect(acc.changeOwnPassword(db, u.ql01, "wrong-pw-0000", NEW_PW)).rejects.toThrow(/tạm khóa/);
    await expect(acc.changeOwnPassword(db, u.ql01, PW, NEW_PW)).rejects.toThrow(/quá nhiều lần|tạm khóa/);
    advance(16);
    await acc.changeOwnPassword(db, u.ql01, PW, NEW_PW);

    // 2FA replay & rate-limit on disableTotp
    const { secret } = await ts.startTotp(db, u.owner);
    const codeNow = totpAt(secret, stepOf(Date.now()));
    await ts.confirmTotp(db, u.owner, codeNow);
    // Replaying the same step immediately to disableTotp must be rejected
    await expect(ts.disableTotp(db, u.owner, codeNow)).rejects.toThrow(/không đúng hoặc đã dùng/);
    for (let i = 0; i < 3; i++) {
      await expect(ts.disableTotp(db, u.owner, "000000")).rejects.toThrow(/không đúng/);
    }
    await expect(ts.disableTotp(db, u.owner, "000000")).rejects.toThrow(/tạm khóa/);
  });
});

describe("H3.5: owner resets passwords and locks accounts", () => {
  test("only the owner resets a password; sessions of that account end", async () => {
    const id = await idOf("kho01@demo.test");
    const { token } = await acc.loginWithLimit(db, "kho01@demo.test", PW);
    for (const who of [u.ql01, u.kho01, u.doitac]) await expect(acc.resetPassword(db, who, id, NEW_PW)).rejects.toThrow(/quyền|đại lý/);
    await acc.resetPassword(db, u.owner, id, NEW_PW);
    expect((await db.query("select 1 from sessions where token_hash is not null and user_id = $1", [id])).rows).toHaveLength(0);
    void token;
    expect((await acc.loginWithLimit(db, "kho01@demo.test", NEW_PW)).user.id).toBe(id);
  });

  test("owner locks and unlocks; a locked account cannot sign in; owner cannot lock themself; others cannot lock", async () => {
    const id = await idOf("tx01@demo.test");
    await expect(acc.setAccountActive(db, u.ql01, id, false)).rejects.toThrow(/quyền/);
    await expect(acc.setAccountActive(db, u.owner, u.owner.id, false)).rejects.toThrow(/của mình/);
    await acc.setAccountActive(db, u.owner, id, false);
    await expect(acc.loginWithLimit(db, "tx01@demo.test", PW)).rejects.toThrow(/không đúng|khóa/);
    await acc.setAccountActive(db, u.owner, id, true);
    expect((await acc.loginWithLimit(db, "tx01@demo.test", PW)).user.id).toBe(id);
  });
});

describe("H3.5: temporary lockout after wrong passwords", () => {
  test("5 wrong passwords lock the email 15 minutes, even for the right password; then it works; others unaffected", async () => {
    for (let i = 0; i < 4; i++) await expect(acc.loginWithLimit(db, "ql01@demo.test", "bad-password-000")).rejects.toThrow(/không đúng/);
    await expect(acc.loginWithLimit(db, "ql01@demo.test", "bad-password-000")).rejects.toThrow(/tạm khóa/);
    await expect(acc.loginWithLimit(db, "QL01@demo.test", PW)).rejects.toThrow(/tạm khóa/);
    expect((await acc.loginWithLimit(db, "ql02@demo.test", PW)).user.id).toBe(u.ql02.id);
    advance(16);
    expect((await acc.loginWithLimit(db, "ql01@demo.test", PW)).user.id).toBe(u.ql01.id);
  });

  test("a correct password resets the count; owner unlocking clears a lockout", async () => {
    for (let i = 0; i < 4; i++) await expect(acc.loginWithLimit(db, "kho01@demo.test", "bad-password-000")).rejects.toThrow();
    await acc.loginWithLimit(db, "kho01@demo.test", PW);
    for (let i = 0; i < 4; i++) await expect(acc.loginWithLimit(db, "kho01@demo.test", "bad-password-000")).rejects.toThrow(/không đúng/);
    await expect(acc.loginWithLimit(db, "kho01@demo.test", "bad-password-000")).rejects.toThrow(/tạm khóa/);
    await acc.setAccountActive(db, u.owner, await idOf("kho01@demo.test"), true);
    expect((await acc.loginWithLimit(db, "kho01@demo.test", PW)).user.id).toBe(u.kho01.id);
  });
});

describe("sign-in lockout cannot be used to lock someone else out (audit 21/11/2026)", () => {
  test("wrong passwords from one address lock that address only; the owner still signs in from their own", async () => {
    for (let i = 0; i < 5; i++) await acc.loginWithLimit(db, "owner@demo.test", "bad-password-000", undefined, undefined, "203.0.113.66").catch(() => undefined);
    await expect(acc.loginWithLimit(db, "owner@demo.test", PW, undefined, undefined, "203.0.113.66")).rejects.toThrow(/tạm khóa/);
    expect((await acc.loginWithLimit(db, "owner@demo.test", PW, undefined, undefined, "198.51.100.10")).user.id).toBe(u.owner.id);
  });

  test("one address spraying many emails is locked for all of them", async () => {
    const spray = "203.0.113.77";
    for (let i = 0; i < acc.LOGIN_CLIENT_MAX_FAILURES; i++) {
      await acc.loginWithLimit(db, `khong-co-${i}@demo.test`, "bad-password-000", undefined, undefined, spray).catch(() => undefined);
    }
    await expect(acc.loginWithLimit(db, "ql02@demo.test", PW, undefined, undefined, spray)).rejects.toThrow(/từ máy này/);
    expect((await acc.loginWithLimit(db, "ql02@demo.test", PW, undefined, undefined, "198.51.100.11")).user.id).toBe(u.ql02.id);
  });

  test("the owner unlocking an account lifts its lockout from every address", async () => {
    for (const ip of ["203.0.113.1", "203.0.113.2"]) {
      for (let i = 0; i < 5; i++) await acc.loginWithLimit(db, "kho01@demo.test", "bad-password-000", undefined, undefined, ip).catch(() => undefined);
    }
    await acc.setAccountActive(db, u.owner, await idOf("kho01@demo.test"), true);
    for (const ip of ["203.0.113.1", "203.0.113.2"]) {
      expect((await acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, undefined, ip)).user.id).toBe(u.kho01.id);
    }
  });
});

describe("H3.5: agency manager adds staff in their own agency", () => {
  test("manager creates staff/driver only in their own agency, whatever agency is sent; staff cannot create", async () => {
    const other = (await dash.listAgencies(db)).find((a) => a.code === "02")!.id;
    await dash.createAccount(db, u.ql01, { email: "new.kho@demo.test", name: "Kho mới", role: "staff", agencyId: other, password: NEW_PW });
    const row = (await db.query<{ agency_id: number; role: string }>("select agency_id, role from staff_users where email = 'new.kho@demo.test'")).rows[0];
    expect({ agency: Number(row.agency_id), role: row.role }).toEqual({ agency: u.ql01.agencyId, role: "staff" });
    for (const role of ["manager", "admin", "partner"]) {
      await expect(dash.createAccount(db, u.ql01, { email: `x.${role}@demo.test`, name: "X", role, agencyId: null, password: NEW_PW })).rejects.toThrow(/nhân viên kho hoặc tài xế/);
    }
    await expect(dash.createAccount(db, u.kho01, { email: "y@demo.test", name: "Y", role: "staff", agencyId: null, password: NEW_PW })).rejects.toThrow(/quyền/);
    const list = await dash.listAccounts(db, u.ql01);
    expect(list.every((a) => a.agencyCode === "01")).toBe(true);
    expect(list.map((a) => a.email)).toContain("new.kho@demo.test");
  });
});
