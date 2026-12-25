import { expect, type Locator, type Page } from "@playwright/test";
import { answerStepUp, enrolTotp, nextOtp } from "./totp";

// Pages render on the server and then hydrate. Typing before hydration is lost on slower engines,
// so wait for the marker the language provider sets after hydration.
export async function open(page: Page, url: string) {
  await page.goto(url);
  await page.waitForSelector('html[data-hydrated="true"]');
  await page.waitForLoadState("networkidle");
}

// Owner decision 12/12/2026: a customer link opens after the customer signs in with Google; the first account
// to open it owns the order. The throw-away E2E server signs in a made-up Google account (`fake`), one per phone.
export async function openLink(page: Page, url: string, senderPhone: string) {
  const email = `khach-${senderPhone.replace(/\D/g, "")}@e2e.test`;
  await open(page, `/api/auth/google/start?fake=${encodeURIComponent(email)}&next=${encodeURIComponent(url)}`);
  await expect(page.getByTestId("customer-login")).toHaveCount(0);
}

// Owner decision 13/12/2026: customers sign in with Google before tracking or creating an order.
export async function signInCustomer(page: Page, next = "/", email = `khach-${Date.now()}-${Math.floor(Math.random() * 1e6)}@e2e.test`) {
  await open(page, `/api/auth/google/start?fake=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`);
  await expect(page.getByTestId("customer-gate")).toHaveCount(0);
}

// Unit 03: the order list filter posts the term (kept in a cookie); it never goes in the URL.
export async function filterOrders(page: Page, term: string) {
  await open(page, "/ops/orders");
  await page.getByLabel("Tìm đơn").fill(term);
  const listed = page.waitForResponse((r) => r.request().method() === "GET" && /\/ops\/orders$/.test(r.url()));
  await page.getByRole("button", { name: "Lọc", exact: true }).click();
  await listed;
  await expect(page).toHaveURL(/\/ops\/orders$/);
  await page.waitForSelector('html[data-hydrated="true"]');
  await page.waitForLoadState("networkidle");
  await expect(page.getByLabel("Tìm đơn")).toHaveValue(term);
}

// The create-order form on /ops/orders is closed until "Tạo đơn mới" is pressed (stays open after a create).
export async function openNewOrder(page: Page) {
  const b = page.getByRole("button", { name: "Tạo đơn mới" });
  if (await b.isVisible()) await b.click();
}

// Mobile layouts repeat some buttons (sticky bottom bar); use the one the user can see.
export function visible(l: Locator): Locator {
  return l.filter({ visible: true }).first();
}

// Unit 10a: owner / manager / partner type the code from their authenticator app (computed in tests/e2e/totp.ts); an
// account without it lands on the setup page and turns it on first, as a real user must. The page then answers
// step-up prompts for that account.
export async function login(page: Page, who: { email: string; password: string }) {
  await open(page, "/login");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Mật khẩu").fill(who.password);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  const otp = page.locator("#login-otp");
  const home = /\/(wh|admin|ops|partner)(\/password)?$/;
  await Promise.race([page.waitForURL(home), otp.waitFor()]);
  if (await otp.isVisible()) {
    // A step another spec used outside nextOtp is refused as "already used" and the page stays put (full-run hang
    // in transfer-statement-09, 2026-12-06): take the next step and try again, a few times at most.
    for (let i = 0; ; i++) {
      await otp.fill(await nextOtp(who.email, 0));
      await page.getByRole("button", { name: "Đăng nhập" }).click();
      if (await page.waitForURL(home, { timeout: 30_000 }).then(() => true, () => false)) break;
      if (i >= 2) throw new Error(`two-step sign-in kept failing for ${who.email}`);
    }
  }
  answerStepUp(page, who.email);
  if (/\/password$/.test(page.url())) {
    await page.waitForSelector('html[data-hydrated="true"]');
    await enrolTotp(page, who.email);
    await open(page, page.url().includes("/partner") ? "/partner" : "/ops");
  }
}

export type NewOrder = { code: string; phone: string };

// Customer creates an order through the 3-step wizard. Weight and size are chosen so the price the
// warehouse measures later differs enough to need the customer's confirmation.
export async function createOrder(page: Page, phone: string): Promise<NewOrder> {
  await open(page, "/ship/new");
  await page.getByLabel("Nước nhận").selectOption({ label: "Hoa Kỳ" });
  await page.getByLabel(/Cân nặng ước tính/).fill("2");
  await page.getByLabel("Dài").fill("30");
  await page.getByLabel("Rộng").fill("20");
  await page.getByLabel("Cao").fill("15");
  await page.getByLabel("Tên mặt hàng").fill("Áo thun cotton");
  await page.getByLabel("Nhóm sản phẩm").selectOption({ index: 1 });
  await page.getByLabel("Giá trị khai báo (VND)").fill("500000");
  // 2 kg -> 4 half-kg -> sample tier 520 000/kg -> 1 040 000 + packaging 120 000
  await expect(page.getByTestId("quote-total").first()).toHaveText(/1\.160\.000/);
  await visible(page.getByRole("button", { name: "Tiếp tục" })).click();

  await page.getByLabel("Họ và tên").nth(0).fill("Nguyễn Văn Khách");
  await page.getByLabel("Số điện thoại").nth(0).fill(phone);
  await page.getByLabel("Email").nth(0).fill("khach@example.com");
  await page.getByLabel("Địa chỉ").nth(0).fill("12 Lê Lợi, Quận 1, TP.HCM");
  await page.getByLabel("Họ và tên").nth(1).fill("John Receiver");
  await page.getByLabel("Số điện thoại").nth(1).fill("+1 415 555 0100");
  await page.getByLabel("Email").nth(1).fill("john@example.com");
  await page.getByLabel("Mã bưu chính").fill("94105");
  await page.getByLabel("Địa chỉ").nth(1).fill("1 Market St, San Francisco, CA");
  await visible(page.getByRole("button", { name: "Tiếp tục" })).click();

  await page.getByLabel(/Tôi đã đọc và đồng ý/).check();
  await visible(page.getByRole("button", { name: "Gửi yêu cầu" })).click();
  await page.waitForURL(/\/ship\/done\//);
  const code = (await page.getByTestId("order-code").textContent())?.trim() ?? "";
  expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]$/);
  return { code, phone };
}

export function uniquePhone(): string {
  return `09${String(Math.floor(Math.random() * 100000000)).padStart(8, "0")}`;
}
