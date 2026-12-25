// @vitest-environment node
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { encryptTotpSecrets, openDatabase, type Db } from "@/server/db";
import { EMAIL_TAKEN, login, sessionForToken, termKey } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import { setClock } from "@/server/clock";
import { openSecret, sha256 } from "@/server/crypto";
import * as acc from "@/server/c/accounts";
import { auditLogPage } from "@/server/c/auditLog";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";
import * as ho from "@/server/c/handover";
import * as md from "@/server/c/media";
import * as pv from "@/server/c/privacy";
import { exportGuard } from "@/server/c/reportExport";
import * as st from "@/server/c/settings";
import * as ts from "@/server/c/twostep";
import { base32Encode, stepOf, totpAt } from "@/server/totp";
import { inspected, quoteAccepted } from "./flow-helpers";

// Unit 10a: mandatory TOTP, step-up, sessions, throttle, held receiver changes, owner-regenerated links,
// encrypted secrets, view audit, export guard.

const PW = "demo-test-password-123";
const SECRET = base32Encode(Buffer.from("10a-test-secret-0123"));
let db: Db;
const u: Record<string, StaffActor> = {};
const tok: Record<string, string> = {};
const code = (offset = 0) => totpAt(SECRET, stepOf(Date.now()) + offset);

beforeEach(async () => {
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW, SEED_TOTP_SECRET: SECRET });
  for (const e of ["owner", "ql01", "kho01", "tx01", "doitac"]) {
    // Seeded TOTP accounts need a code; each account has its own last-used step, so the same code works across them.
    const r = await login(db, `${e}@demo.test`, PW, code(-1));
    u[e] = r.user;
    tok[e] = r.token;
  }
});
afterEach(() => setClock(null));

describe("M1: per-account delay", () => {
  test("from the 10th failure in a row (any address) each try waits, at most 60 s; success resets", async () => {
    const t0 = Date.now();
    setClock(() => new Date(t0));
    for (let i = 0; i < acc.LOGIN_DELAY_FROM; i++) {
      await acc.loginWithLimit(db, "kho01@demo.test", "sai-mat-khau-000", undefined, undefined, `198.51.100.${i}`).catch(() => undefined);
    }
    await expect(acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, undefined, "203.0.113.9")).rejects.toThrow(/Chờ 1 giây/);
    setClock(() => new Date(t0 + 1500));
    await expect(acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, undefined, "203.0.113.9")).resolves.toBeTruthy();
    expect(await acc.loginDelaySeconds(db, "kho01@demo.test")).toBe(0);
    expect((await db.query("select 1 from c_attempts where key like 'loginacct:%'")).rows).toHaveLength(0);
  });

  test("a guesser cannot keep the real user out: an address the account signed in from skips the delay", async () => {
    const t0 = Date.now();
    setClock(() => new Date(t0));
    await acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, undefined, "203.0.113.50");
    for (let i = 0; i < acc.LOGIN_DELAY_FROM + 5; i++) {
      await acc.loginWithLimit(db, "kho01@demo.test", "sai-mat-khau-000", undefined, undefined, `198.51.100.${100 + i}`).catch(() => undefined);
    }
    expect(await acc.loginDelaySeconds(db, "kho01@demo.test")).toBeGreaterThan(0);
    await expect(acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, undefined, "203.0.113.77")).rejects.toThrow(/Chờ/);
    await expect(acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, undefined, "203.0.113.50")).resolves.toBeTruthy();
  });
});

describe("M4: receiver change after checking waits for the owner", () => {
  async function checkedOrder() {
    const routeId = (await dash.listRoutes(db))[0].id;
    const { code: c, token } = await co.createDraft(db, u.ql01, { senderPhone: "0912000111", routeId });
    await co.declare(db, token, {
      senderName: "Nguyễn Văn Gửi", senderAddress: "12 Phố Huế", receiverName: "Trần Thị Nhận", receiverPhone: "0909123456", receiverProvince: "TP. Hồ Chí Minh",
      receiverAddress: "34 Lê Lợi", deliveryMode: "door", payer: "receiver", codVnd: 0, parcels: 1, weightKg: 2, items: [{ name: "Áo", qty: 1 }], noProhibited: true, policyAccepted: true,
    });
    await quoteAccepted(db, u.ql01, c, token);
    const view = (await co.customerView(db, token))!;
    await ho.pickup(db, u.tx01, c, view.pickupPayload!.split(":")[2], view.parcels);
    const { id } = await ho.createHandover(db, u.tx01, { kind: "driver_agency", subjects: view.parcels.map((p) => `parcel:${p}`) });
    for (const p of view.parcels) await ho.receiveItem(db, u.kho01, id, p);
    await ho.confirmHandover(db, u.kho01, id, { allowMissing: false });
    await co.startCheck(db, u.kho01, c);
    await inspected(db, u.kho01, c);
    return c;
  }

  test("held, owner notified, other fields applied at once; reject leaves the order unchanged; manager sees no values", async () => {
    const c = await checkedOrder();
    const d = await co.orderDetail(db, u.ql01, c);
    await co.editOrder(db, u.ql01, c, d.version, { receiver_address: "99 Đường Mới", receiver_name: "Người Khác" }, "Khách gọi đổi");
    expect((await db.query<{ receiver_address: string }>("select receiver_address from c_orders where code = $1", [c])).rows[0].receiver_address).toBe("34 Lê Lợi");
    expect((await db.query("select 1 from c_notifications where user_id = $1 and kind = 'pii_pending' and subject = $2", [u.owner.id, c])).rows.length).toBe(1);
    const mgr = (await co.pendingPiiChange(db, u.ql01, c))!;
    expect(mgr.fields.sort()).toEqual(["receiver_address", "receiver_name"]);
    expect(mgr.changes).toBeNull();
    const own = (await co.pendingPiiChange(db, u.owner, c))!;
    expect(own.changes!.find((x) => x.field === "receiver_address")).toMatchObject({ from: "34 Lê Lợi", to: "99 Đường Mới" });
    await expect(co.decidePiiChange(db, u.ql01, c, true)).rejects.toThrow(/quyền/);
    await co.decidePiiChange(db, u.owner, c, false);
    expect(await co.pendingPiiChange(db, u.owner, c)).toBeNull();
    expect((await db.query<{ receiver_name: string }>("select receiver_name from c_orders where code = $1", [c])).rows[0].receiver_name).toBe("Trần Thị Nhận");
    expect((await db.query("select 1 from c_notifications where user_id = $1 and kind = 'pii_decided'", [u.ql01.id])).rows.length).toBe(1);
    // The owner's own edit applies at once.
    const d2 = await co.orderDetail(db, u.owner, c);
    await co.editOrder(db, u.owner, c, d2.version, { receiver_address: "1 Chủ Sửa" }, "chủ sửa");
    expect((await db.query<{ receiver_address: string }>("select receiver_address from c_orders where code = $1", [c])).rows[0].receiver_address).toBe("1 Chủ Sửa");
  });

  test("approving an old request after the owner edited the receiver is refused, so the newer edit is not undone", async () => {
    const c = await checkedOrder();
    await co.editOrder(db, u.ql01, c, (await co.orderDetail(db, u.ql01, c)).version, { receiver_name: "A Mới" }, "Khách gọi đổi");
    await co.editOrder(db, u.owner, c, (await co.orderDetail(db, u.owner, c)).version, { receiver_name: "B Chủ Sửa" }, "chủ sửa");
    await expect(co.decidePiiChange(db, u.owner, c, true)).rejects.toThrow(/đã đổi sau/);
    expect((await db.query<{ receiver_name: string }>("select receiver_name from c_orders where code = $1", [c])).rows[0].receiver_name).toBe("B Chủ Sửa");
    await co.decidePiiChange(db, u.owner, c, false); // reject still closes it
    expect(await co.pendingPiiChange(db, u.owner, c)).toBeNull();
  });
});

describe("M5: owner-regenerated link", () => {
  test("browsers trusted after an owner's new link are flagged; customer actions from them are audited via owner_regen", async () => {
    const routeId = (await dash.listRoutes(db))[0].id;
    const { code: c } = await co.createDraft(db, u.ql01, { senderPhone: "0912000222", routeId });
    const { token } = await co.regenerateLink(db, u.owner, c);
    const r = await co.declare(db, token, {
      senderName: "A", senderAddress: "B", receiverName: "C", receiverPhone: "0909123457", receiverProvince: "TP. Hồ Chí Minh", receiverAddress: "D",
      deliveryMode: "door", payer: "receiver", codVnd: 0, parcels: 1, weightKg: 2, items: [{ name: "Áo", qty: 1 }], noProhibited: true, policyAccepted: true,
    }, { device: null });
    expect((await db.query<{ owner_regen: boolean }>("select owner_regen from c_link_devices where order_code = $1", [c])).rows[0].owner_regen).toBe(true);
    const declared = (await db.query<{ detail: Record<string, unknown> }>("select detail from audit_log where action = 'c.order.declared' and order_code = $1", [c])).rows[0];
    expect(declared.detail.via).toBe("owner_regen");
    await md.recordMedia(db, { type: "customer", orderCode: c, method: "link" }, { id: randomUUID(), owner: `order:${c}`, purpose: "declare", kind: "photo", fileName: "a.jpg", mime: "image/jpeg", sizeBytes: 2000 });
    await co.quoteOrder(db, u.ql01, c, { feeVnd: 100000 });
    await co.confirmQuote(db, token, { termsAccepted: true, feeVnd: 100000 }, r.deviceSecret);
    const q = (await db.query<{ detail: Record<string, unknown> }>("select detail from audit_log where action = 'c.order.quote_confirmed' and order_code = $1", [c])).rows[0];
    expect(q.detail.via).toBe("owner_regen");
    // A manager's link (before declaration) is not flagged.
    const other = await co.createDraft(db, u.ql01, { senderPhone: "0912000333", routeId });
    await co.regenerateLink(db, u.ql01, other.code);
    expect((await db.query<{ r: unknown }>("select link_owner_regen_at as r from c_orders where code = $1", [other.code])).rows[0].r).toBeNull();
  });
});

describe("M6 / D4 / L2: view audit, owner audit screen, export guard, generic duplicate email", () => {
  test("privacy lookup and list views keep only keyed hashes; audit screen filters and pages; only the owner", async () => {
    await pv.findSubject(db, u.owner, "0912000111");
    await co.logListView(db, u.ql01, "orders", { page: 2, rows: 3, term: "Nguyễn Văn" });
    const all = JSON.stringify((await db.query("select detail from audit_log where action in ('c.privacy.lookup','c.list.viewed')")).rows);
    expect(all).not.toContain("0912000111");
    expect(all).not.toContain("Nguyễn");
    expect(all).toContain(termKey("q", "Nguyễn Văn"));
    const pageView = await auditLogPage(db, u.owner, { userId: u.ql01.id, action: "c.list" });
    expect(pageView.rows).toHaveLength(1);
    expect(pageView.rows[0].detail).toContain("\"rows\":3");
    for (let i = 0; i < 60; i++) await co.logListView(db, u.kho01, "orders", { page: 1, rows: 0 });
    const p1 = await auditLogPage(db, u.owner, { userId: u.kho01.id });
    expect(p1.rows).toHaveLength(50);
    expect(p1.hasMore).toBe(true);
    expect((await auditLogPage(db, u.owner, { userId: u.kho01.id, page: 2 })).rows.length).toBeGreaterThanOrEqual(10);
    await expect(auditLogPage(db, u.ql01, {})).rejects.toThrow(/quyền/);
    // Red team 17/12/2026: an impossible date or a control character in the filter failed the whole page.
    expect((await auditLogPage(db, u.owner, { userId: u.kho01.id, from: "2026-02-30", to: "2026-13-01", action: "c.\u0000" })).rows.length).toBe(50);
  });

  test("daily export cap per account, from the setting; refusal audited", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_export_daily_cap: "2" });
    const w = await exportGuard(db, u.ql01, "c.report.exported");
    expect(w.email).toBe("ql01@demo.test");
    expect(w.requestId).toMatch(/^[0-9a-f-]{36}$/);
    await exportGuard(db, u.ql01, "c.order.pdf_exported"); // second of two
    await expect(exportGuard(db, u.ql01, "c.report.exported")).rejects.toThrow(/2 lần hôm nay/);
    await expect(exportGuard(db, u.owner, "c.order.pdf_exported")).resolves.toBeTruthy();
    expect((await db.query("select 1 from audit_log where actor_id = $1 and outcome = 'failure' and detail->>'reason' = 'daily_cap'", [u.ql01.id])).rows.length).toBe(1);
  });

  test("parallel exports cannot all pass the daily cap", async () => {
    await st.saveConsolidationSettings(db, u.owner, { c_export_daily_cap: "3" });
    const r = await Promise.allSettled(Array.from({ length: 8 }, () => exportGuard(db, u.kho01, "c.report.exported")));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(3);
  });

  test("a taken email gets the generic message", async () => {
    await expect(dash.createAccount(db, u.ql01, { email: "kho02@demo.test", name: "X", role: "staff", agencyId: null, password: "mat-khau-dai-12345" })).rejects.toThrow(EMAIL_TAKEN);
  });
});
