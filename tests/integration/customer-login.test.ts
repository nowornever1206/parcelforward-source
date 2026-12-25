// @vitest-environment node
import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase, type Db } from "@/server/db";
import { login } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";
import * as ca from "@/server/c/customerAuth";

// Owner decision 12/12/2026: the customer signs in with Google; the first account to open a link owns the order.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
let routeId: number;

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01"]) u[e] = (await login(db, `${e}@demo.test`, PW)).user;
  routeId = (await dash.listRoutes(db))[0].id;
});

const draft = () => co.createDraft(db, u.kho01, { senderPhone: "0912000111", routeId });
const signIn = async (email: string) => (await ca.customerForSession(db, (await ca.googleSignIn(db, { sub: `sub-${email}`, email })).token))!;

describe("customer Google sign-in on the link", () => {
  test("no session: refused; the first account to open the link owns it; another account is refused", async () => {
    const { code } = await draft();
    await expect(ca.requireLinkLogin(db, code, null)).rejects.toThrow(/Đăng nhập bằng Google/);
    const a = await signIn("an.nguyen@gmail.com");
    expect(await ca.linkLoginState(db, code, a)).toEqual({ signedIn: true, owns: true, otherOwner: null });
    await ca.requireLinkLogin(db, code, a);

    const b = await signIn("binh@gmail.com");
    expect(await ca.linkLoginState(db, code, b)).toEqual({ signedIn: true, owns: false, otherOwner: "an***@gmail.com" });
    await expect(ca.requireLinkLogin(db, code, b)).rejects.toThrow(/tài khoản Google khác/);
  });

  test("signing in again keeps the same account (same Google id) and its orders", async () => {
    const { code } = await draft();
    const a = await signIn("an@gmail.com");
    await ca.linkLoginState(db, code, a);
    const again = await signIn("an@gmail.com");
    expect(again.id).toBe(a.id);
    expect((await ca.myOrders(db, again.id)).map((o) => o.code)).toEqual([code]);
  });

  test("Đơn của tôi lists only the orders the account owns", async () => {
    const one = await draft();
    const two = await draft();
    const a = await signIn("an@gmail.com");
    const b = await signIn("binh@gmail.com");
    await ca.linkLoginState(db, one.code, a);
    await ca.linkLoginState(db, two.code, b);
    await ca.linkLoginState(db, two.code, a); // a opens b's link: does not take it
    expect((await ca.myOrders(db, a.id)).map((o) => o.code)).toEqual([one.code]);
    expect((await ca.myOrders(db, b.id)).map((o) => o.code)).toEqual([two.code]);
  });

  test("sign-out ends the session", async () => {
    const s = await ca.googleSignIn(db, { sub: "x", email: "x@gmail.com" });
    expect(await ca.customerForSession(db, s.token)).not.toBeNull();
    await ca.customerLogout(db, s.token);
    expect(await ca.customerForSession(db, s.token)).toBeNull();
  });

  test("only the owner takes an order off an account; then the next account to open it owns it", async () => {
    const { code } = await draft();
    const a = await signIn("an@gmail.com");
    const b = await signIn("binh@gmail.com");
    await ca.linkLoginState(db, code, a);
    await expect(ca.unbindOrderAccount(db, u.ql01, code)).rejects.toThrow(/Chỉ chủ hệ thống/);
    await ca.unbindOrderAccount(db, u.owner, code);
    expect((await ca.linkLoginState(db, code, b)).owns).toBe(true);
  });
});
