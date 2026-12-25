// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import * as acc from "@/server/c/accounts";
import { exportGuard } from "@/server/c/reportExport";
import { openDatabase, type Db } from "@/server/db";

// Unit 11: security events from unit 10a reach the owner's existing alert channel (Telegram here): a login lock,
// an owner sign-in from an address not seen before, every export. No address or customer data in the text.
const PW = "demo-test-password-123";
let db: Db;
const sent: string[] = [];

beforeAll(async () => {
  process.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  process.env.TELEGRAM_CHAT_ID = "42";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { body: string }) => {
    if (String(url).includes("api.telegram.org")) sent.push(JSON.parse(init.body).text);
    return new Response("{}", { status: 200 });
  }));
  db = await openDatabase(undefined, { SEED_DEMO_PASSWORD: PW });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  await db.close();
});

const waitFor = (re: RegExp, count = 1) => vi.waitFor(() => expect(sent.filter((t) => re.test(t)).length).toBe(count), { timeout: 3000 });

describe("security alerts", () => {
  test("owner sign-in from a new address alerts once per address", async () => {
    await acc.loginWithLimit(db, "owner@demo.test", PW, undefined, false, "203.0.113.7");
    await waitFor(/owner@demo\.test vừa đăng nhập từ một địa chỉ mạng mới/);
    await acc.loginWithLimit(db, "owner@demo.test", PW, undefined, false, "203.0.113.7");
    await acc.loginWithLimit(db, "kho01@demo.test", PW, undefined, false, "198.51.100.1"); // not an owner
    await new Promise((r) => setTimeout(r, 200));
    await waitFor(/địa chỉ mạng mới/, 1);
    await acc.loginWithLimit(db, "owner@demo.test", PW, undefined, false, "198.51.100.9");
    await waitFor(/địa chỉ mạng mới/, 2);
    expect(sent.join("\n")).not.toMatch(/203\.0\.113\.7|198\.51\.100/);
  });

  test("a login lock alerts, naming only a real account", async () => {
    for (let i = 0; i < 5; i++) await acc.loginWithLimit(db, "ql01@demo.test", "sai-mat-khau-0000", undefined, false, "192.0.2.5").catch(() => undefined);
    await waitFor(/Tài khoản ql01@demo\.test bị khóa 15 phút/);
    for (let i = 0; i < 5; i++) await acc.loginWithLimit(db, "0901234567@khong.co", "sai-mat-khau-0000", undefined, false, "192.0.2.6").catch(() => undefined);
    await waitFor(/Một email không có tài khoản bị khóa/);
    expect(sent.join("\n")).not.toContain("0901234567");
  });

  test("every export alerts with who and the request id", async () => {
    const owner = (await acc.loginWithLimit(db, "owner@demo.test", PW, undefined, false, "203.0.113.7")).user;
    const w = await exportGuard(db, owner, "c.report.exported");
    await waitFor(new RegExp(`Xuất dữ liệu \\(c\\.report\\.exported\\) bởi owner@demo\\.test, mã yêu cầu ${w.requestId}`));
  });
});
