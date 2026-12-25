import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open } from "./helpers";

// Accounts of the consolidation area (plan 04: H3.5). Every device profile shares one database,
// so each run creates its own account with a unique email and changes nothing shared.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "account screens: Chromium + iPhone Safari");

// Test-only passwords.
const FIRST_PW = "e2e-first-password-1";
const OWN_PW = "e2e-own-password-22";
const RESET_PW = "e2e-reset-password-333";

async function fresh(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  return ctx.newPage();
}

async function as(browser: Browser, email: string, password = DEMO_PASSWORD): Promise<Page> {
  const page = await fresh(browser);
  await login(page, { email, password });
  return page;
}

async function tryLogin(page: Page, email: string, password: string) {
  await open(page, "/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(password);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
}

test("H3.5: manager adds own staff; staff changes password; owner locks, unlocks and resets; wrong passwords lock sign-in", async ({ browser }) => {
  const email = `kho.${Date.now()}.${test.info().project.name}@e2e.test`;
  const name = `Kho thử ${Date.now() % 100000}`;

  // Manager: only staff/driver of their own agency; sees only their agency's accounts.
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/accounts");
  await expect(ql.getByRole("heading", { name: "Thêm đại lý" })).toHaveCount(0);
  await expect(ql.getByTestId("account-ql02@demo.test")).toHaveCount(0);
  await ql.getByLabel("Họ tên").fill(name);
  await ql.getByLabel("Email đăng nhập").fill(email);
  await ql.getByLabel("Vai trò").selectOption("staff");
  await ql.getByLabel("Mật khẩu ban đầu (≥ 10 ký tự)").fill(FIRST_PW);
  await ql.getByRole("button", { name: "Tạo tài khoản" }).click();
  await expect(ql.getByText("Đã tạo tài khoản.")).toBeVisible();
  await expect(ql.getByTestId(`account-${email}`)).toContainText("ĐL 01");
  await expect(ql.getByRole("button", { name: `Khóa ${name}` })).toHaveCount(0);

  // Staff changes their own password.
  const kho = await as(browser, email, FIRST_PW);
  await open(kho, "/ops/password");
  // Unit 07: no VAPID keys on this server, so no push card.
  await expect(kho.getByLabel("Mật khẩu hiện tại")).toBeVisible();
  await expect(kho.getByTestId("push-toggle")).toHaveCount(0);
  await kho.getByLabel("Mật khẩu hiện tại").fill(FIRST_PW);
  await kho.getByLabel("Mật khẩu mới (≥ 10 ký tự)").fill(OWN_PW);
  await kho.getByLabel("Nhập lại mật khẩu mới").fill(OWN_PW);
  await kho.getByRole("button", { name: "Đổi mật khẩu" }).click();
  await expect(kho.getByText("Đã đổi mật khẩu.")).toBeVisible();
  const again = await as(browser, email, OWN_PW);

  // Owner locks the account: its session ends and it cannot sign in. Then unlocks and resets.
  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/accounts");
  const row = owner.getByTestId(`account-${email}`);
  await row.getByRole("button", { name: `Khóa ${name}` }).click();
  await expect(row).toContainText("Đã khóa");
  await open(again, "/ops");
  await expect(again).toHaveURL(/\/login/);
  const probe = await fresh(browser);
  await tryLogin(probe, email, OWN_PW);
  await expect(probe.getByText(/không đúng|bị khóa/)).toBeVisible();

  await row.getByRole("button", { name: `Mở khóa ${name}` }).click();
  await expect(row).not.toContainText("Đã khóa");
  await row.getByLabel(`Mật khẩu mới cho ${name}`).fill(RESET_PW);
  await row.getByRole("button", { name: `Đặt lại mật khẩu ${name}` }).click();
  await expect(row.getByText("Đã đặt lại mật khẩu.")).toBeVisible();
  await as(browser, email, RESET_PW);

  // 5 wrong passwords lock sign-in for this email, even with the right password.
  for (let i = 0; i < 4; i++) {
    await tryLogin(probe, email, "e2e-wrong-password-0");
    await expect(probe.getByText(/không đúng/)).toBeVisible();
  }
  await tryLogin(probe, email, "e2e-wrong-password-0");
  await expect(probe.getByText(/tạm khóa/)).toBeVisible();
  await tryLogin(probe, email, RESET_PW);
  await expect(probe.getByText(/tạm khóa/)).toBeVisible();
});
