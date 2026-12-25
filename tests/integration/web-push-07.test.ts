// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const sendNotification = vi.fn();
vi.mock("web-push", () => ({ sendNotification: (...a: unknown[]) => sendNotification(...a) }));

import { openDatabase, type Db } from "@/server/db";
import { login, logout } from "@/server/auth";
import type { StaffActor } from "@/server/audit";
import * as co from "@/server/c/orders";
import * as dash from "@/server/c/dashboard";
import * as acc from "@/server/c/accounts";
import * as push from "@/server/c/push";
import { runSlaSweep } from "@/server/c/alerts";
import { quoteAccepted } from "./flow-helpers";

// Unit 07: Web Push copies a few notifications to subscribed devices, after commit, with no customer data.

const PW = "demo-test-password-123";
let db: Db;
const u: Record<string, StaffActor> = {};
const tok: Record<string, string> = {};
let routeId: number;

const C = {
  senderName: "Lê Thị Bảomật", senderPhone: "0912333444", senderAddress: "9 Ngõ Kínđáo, Hà Nội",
  receiverName: "Phạm Văn Ẩndanh", receiverPhone: "0909888777", receiverProvince: "Đà Nẵng", receiverAddress: "21 Đường Riêngtư",
};
const PII = ["Bảomật", "333444", "Kínđáo", "Ẩndanh", "888777", "Riêngtư", "Đà Nẵng"];

const endpoint = (who: string) => `https://fcm.googleapis.com/fcm/send/${who}-device`;
const sub = (who: string) => ({ endpoint: endpoint(who), keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } });
const subscribe = (who: string) => push.savePushSubscription(db, u[who], tok[who], sub(who));
const subs = async () => (await db.query<{ endpoint: string }>("select endpoint from c_push_subscriptions order by endpoint")).rows.map((r) => r.endpoint);
const sentTo = () => sendNotification.mock.calls.map((c) => (c[0] as { endpoint: string }).endpoint);
const payloads = () => sendNotification.mock.calls.map((c) => JSON.parse(String(c[1])) as Record<string, string>);

async function pickupAccepted() {
  const { code, token } = await co.createDraft(db, u.kho01, { senderPhone: C.senderPhone, routeId });
  await co.declare(db, token, {
    ...C, deliveryMode: "door", payer: "sender", codVnd: 0, parcels: 2, weightKg: 4, items: [{ name: "Ấm trà", qty: 1 }], sendMode: "pickup",
    noProhibited: true, policyAccepted: true,
  });
  await quoteAccepted(db, u.ql01, code, token);
  return code;
}

beforeEach(async () => {
  vi.stubEnv("VAPID_PUBLIC_KEY", "test-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.test");
  sendNotification.mockReset();
  sendNotification.mockResolvedValue({ statusCode: 201 });
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
  for (const e of ["owner", "ql01", "kho01", "tx01", "tx02"]) {
    const r = await login(db, `${e}@demo.test`, PW);
    u[e] = r.user;
    tok[e] = r.token;
  }
  routeId = (await dash.listRoutes(db))[0].id;
});
afterEach(() => vi.unstubAllEnvs());

describe("sending", () => {
  test("pickup accepted: the driver's device gets one push after commit, title/body/url only, no customer data", async () => {
    await subscribe("tx01");
    await subscribe("tx02");
    const code = await pickupAccepted();
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalled());
    expect(sentTo()).toEqual([endpoint("tx01")]);
    const p = payloads()[0];
    expect(Object.keys(p).sort()).toEqual(["body", "title", "url"]);
    expect(p.url).toBe(`/ops/orders/${code}`);
    for (const s of PII) expect(String(sendNotification.mock.calls[0][1])).not.toContain(s);
  });

  test("agency rows go to its managers only; kinds outside the list never push", async () => {
    await subscribe("ql01");
    await subscribe("kho01");
    await push.sendPush(db, [
      { agencyId: u.ql01.agencyId, kind: "blocked", subject: "ABCD-EFGH-K", message: `Đơn bị chặn: ${C.senderName} ${C.senderPhone}` },
      { agencyId: u.ql01.agencyId, kind: "declared", subject: "ABCD-EFGH-K", message: "x" },
    ]);
    expect(sentTo()).toEqual([endpoint("ql01")]);
    expect(payloads()[0]).toEqual({ title: "Đơn bị chặn", body: "Đơn ABCD-EFGH-K bị chặn, cần xử lý.", url: "/ops/orders/ABCD-EFGH-K" });
  });

  test("410 deletes the subscription; any other failure is logged and never thrown", async () => {
    await subscribe("tx01");
    const notice = { userId: u.tx01.id, kind: "released", subject: "ABCD-EFGH-K", message: "x" };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("boom"), { statusCode: 500 }));
    await expect(push.sendPush(db, [notice])).resolves.toBeUndefined();
    expect(await subs()).toEqual([endpoint("tx01")]);
    expect(err).toHaveBeenCalled();
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("gone"), { statusCode: 410 }));
    await push.sendPush(db, [notice]);
    expect(await subs()).toEqual([]);
    // A failing push service does not reach the user's action.
    await subscribe("tx01");
    sendNotification.mockRejectedValue(new Error("network down"));
    await expect(pickupAccepted()).resolves.toMatch(/-/);
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalledTimes(3));
    err.mockRestore();
  });

  test("SLA sweep: several stuck orders become one push per device", async () => {
    await subscribe("ql01");
    const a = await pickupAccepted();
    const b = await pickupAccepted();
    await db.query("update c_orders set updated_at = now() - interval '400 hours' where code = any($1::text[])", [[a, b]]);
    sendNotification.mockClear();
    await runSlaSweep(db);
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalled());
    expect(sentTo()).toEqual([endpoint("ql01")]);
    expect(payloads()[0].body).toMatch(/^\d+ thông báo mới\.$/);
  });
});

describe("subscriptions", () => {
  test("removed on logout of that device, deactivation and password reset", async () => {
    await subscribe("tx01");
    const other = await login(db, "tx01@demo.test", PW);
    await push.savePushSubscription(db, u.tx01, other.token, sub("tx01-phone2"));
    await logout(db, tok.tx01);
    expect(await subs()).toEqual([endpoint("tx01-phone2")]);
    await acc.resetPassword(db, u.owner, u.tx01.id, "a-new-password-123");
    expect(await subs()).toEqual([]);
    const again = await login(db, "tx01@demo.test", "a-new-password-123");
    await push.savePushSubscription(db, u.tx01, again.token, sub("tx01"));
    await acc.setAccountActive(db, u.owner, u.tx01.id, false);
    expect(await subs()).toEqual([]);
  });

  test("refused: unknown push host, another user's session, VAPID missing (then nothing is sent)", async () => {
    await expect(push.savePushSubscription(db, u.tx01, tok.tx01, { ...sub("tx01"), endpoint: "https://169.254.169.254/latest" })).rejects.toThrow();
    await expect(push.savePushSubscription(db, u.tx01, tok.tx01, { ...sub("tx01"), endpoint: "http://fcm.googleapis.com/x" })).rejects.toThrow();
    await expect(push.savePushSubscription(db, u.tx01, tok.kho01, sub("tx01"))).rejects.toThrow();
    await subscribe("tx01");
    expect(await push.pushOnHere(db, u.tx01, endpoint("tx01"))).toBe(true);
    expect(await push.pushOnHere(db, u.kho01, endpoint("tx01"))).toBe(false);
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    await expect(subscribe("kho01")).rejects.toThrow(/chưa được bật/);
    await push.sendPush(db, [{ userId: u.tx01.id, kind: "released", subject: "ABCD-EFGH-K", message: "x" }]);
    await pickupAccepted();
    await new Promise((r) => setTimeout(r, 50));
    expect(sendNotification).not.toHaveBeenCalled();
  });
});
