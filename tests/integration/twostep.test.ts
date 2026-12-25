// @vitest-environment node
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { loginWithLimit } from "@/server/c/accounts";
import * as ts from "@/server/c/twostep";
import { base32Decode, base32Encode, stepOf, totpAt, verifyTotp } from "@/server/totp";

// Plan 11 (R7): two-step sign-in with an authenticator app (RFC 6238).

describe("TOTP algorithm", () => {
  test("RFC 6238 test vectors (SHA-1, 8 digits) and base32 round trip", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
    expect(totpAt(secret, stepOf(59_000), 8)).toBe("94287082");
    expect(totpAt(secret, stepOf(1111111109_000), 8)).toBe("07081804");
    expect(totpAt(secret, stepOf(1234567890_000), 8)).toBe("89005924");
    expect(totpAt(secret, stepOf(20000000000_000), 8)).toBe("65353130");
  });
  test("accepts the current code and one step of drift, nothing else", () => {
    const s = base32Encode(Buffer.from("12345678901234567890"));
    const t = 1_700_000_000_000;
    expect(verifyTotp(s, totpAt(s, stepOf(t)), t)).toBe(stepOf(t));
    expect(verifyTotp(s, totpAt(s, stepOf(t) - 1), t)).toBe(stepOf(t) - 1);
    expect(verifyTotp(s, totpAt(s, stepOf(t) + 2), t)).toBeNull();
    expect(verifyTotp(s, "12ab56", t)).toBeNull();
  });
});

const PW = "demo-test-password-123";
let db: Db;
let owner: StaffActor, ql: StaffActor, kho: StaffActor;

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  owner = (await login(db, "owner@demo.test", PW)).user;
  ql = (await login(db, "ql01@demo.test", PW)).user;
  kho = (await login(db, "kho01@demo.test", PW)).user;
});

describe("turning on, signing in, turning off", () => {
  test("managers may use it; warehouse staff cannot; the owner resets a manager's lost phone (an owner's only by server script)", async () => {
    const { secret } = await ts.startTotp(db, ql);
    await ts.confirmTotp(db, ql, totpAt(secret, stepOf(Date.now())));
    await expect(ts.startTotp(db, kho)).rejects.toThrow(/quyền/);
    await expect(ts.resetTotp(db, ql, owner.id)).rejects.toThrow(/quyền/);
    await expect(ts.resetTotp(db, owner, owner.id)).rejects.toThrow(/create-owner -- --reset/); // unit 10a: never an owner, own or another
    await ts.resetTotp(db, owner, ql.id);
    expect((await ts.totpStatus(db, ql)).enabled).toBe(false);
    await expect(login(db, "ql01@demo.test", PW)).resolves.toBeTruthy();
  });
});
