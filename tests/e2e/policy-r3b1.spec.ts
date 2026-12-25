import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";

// C1 (plan 07): public data-processing policy page, linked from the login page and the customer link.
// Read-only checks plus one new order per run, so device profiles can share one database.

test("policy page is public, versioned, has no invented company details and fits 360px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page, "/chinh-sach-du-lieu");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Chính sách xử lý dữ liệu cá nhân");
  await expect(page.getByTestId("policy-version")).toContainText("Phiên bản 1");
  await expect(page.getByTestId("policy-version")).toContainText("chờ luật sư duyệt");
  const text = (await page.locator("main").innerText()).toLowerCase();
  for (const must of ["gps", "nhận diện khuôn mặt", "90 ngày", "[tên doanh nghiệp]", "đối tác", "xóa"]) expect(text).toContain(must);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("login page links to the policy", async ({ page }) => {
  await open(page, "/login");
  await page.getByRole("link", { name: /Chính sách xử lý dữ liệu/ }).first().click();
  await expect(page).toHaveURL(/\/chinh-sach-du-lieu$/);
});

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("customer link page links to the policy", async ({ browser, page }) => {
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912000111");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();
  await openLink(page, new URL(link).pathname, "0912000111");
  await expect(page.getByRole("link", { name: /Chính sách xử lý dữ liệu/ }).first()).toHaveAttribute("href", "/chinh-sach-du-lieu");
});
