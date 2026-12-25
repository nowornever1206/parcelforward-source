import { expect, test } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openNewOrder, signInCustomer } from "./helpers";

// Unit 01 (owner decisions of 05/12/2026): legacy single-warehouse screens send every staff role to /ops,
// and a customer link of a finished or cancelled order lands on /track with no form.

const LEGACY: [string, RegExp][] = [
  ["/wh", /\/ops$/],
  ["/wh/scan", /\/ops\/scan$/],
  ["/wh/orders", /\/ops\/orders$/],
  ["/wh/orders/ABCD-EFGH-J", /\/ops\/orders\/ABCD-EFGH-J$/],
  ["/wh/pack", /\/ops\/boxes$/],
  ["/admin", /\/ops$/],
  ["/admin/orders", /\/ops\/orders$/],
  ["/admin/orders/ABCD-EFGH-J", /\/ops\/orders\/ABCD-EFGH-J$/],
  ["/admin/customers", /\/ops\/orders$/],
  ["/ship/new", /\/ops\/orders$/],
];

for (const who of ["owner", "ql01", "kho01"]) {
  test(`legacy URLs redirect to /ops for ${who}`, async ({ page }) => {
    await login(page, { email: `${who}@demo.test`, password: DEMO_PASSWORD });
    await expect(page).toHaveURL(/\/ops$/); // nobody lands on /admin or /wh any more
    for (const [from, to] of LEGACY) {
      await page.goto(from);
      await expect(page, from).toHaveURL(to);
    }
  });
}

test("a visitor without a staff session on /ship/new lands on tracking, and the home page has no link to the legacy form", async ({ page }) => {
  await page.goto("/ship/new");
  await expect(page).toHaveURL(/\/track$/);
  await open(page, "/");
  await expect(page.locator('a[href="/ship/new"]')).toHaveCount(0);
});

// Owner decision 13/12/2026: a customer signs in with Google, starts an order, then declares on the usual link page.
test("a signed-in customer creates an order from the first screen and lands on the declaration form", async ({ page }) => {
  await signInCustomer(page, "/don-cua-toi");
  await expect(page.getByText(/Xin chào/)).toBeVisible();
  await page.locator('a.btn[href="/tao-don"]').click(); // the big button (the bar above has a "Tạo đơn" chip too)
  await page.waitForURL(/\/tao-don$/);
  await page.waitForSelector('html[data-hydrated="true"]');
  await expect(page.getByRole("heading", { name: /^Bước 1\/5/ })).toBeVisible();
  await page.getByLabel("Họ tên người gửi").fill("Nguyễn Văn Tạo");
  await page.getByLabel("SĐT người gửi").fill("0912 303 404");
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await page.getByRole("radio", { name: /^Trong nước/ }).click();
  await page.getByLabel("Tỉnh/thành nhận hàng").selectOption("TP. Hồ Chí Minh");
  const agency = page.getByLabel("Gửi tại điểm nào");
  if (await agency.count()) await agency.selectOption({ index: 1 });
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await page.waitForURL(/\/k\/[\w-]+\?buoc=3$/);
  await expect(page.getByRole("heading", { name: "Khai báo gửi hàng" })).toBeVisible();
  await expect(page.getByTestId("customer-status")).toContainText("Chờ bạn khai");
  await expect(page.getByRole("heading", { name: /^Bước 3\/5/ })).toBeVisible(); // already signed in: the form opens at once, on step 3
  await expect(page.getByRole("textbox", { name: "Số kiện", exact: true })).toBeVisible();
});

test("a finished order's link lands on /track: status only, no declaration form", async ({ browser, page: c }) => {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const ql = await ctx.newPage();
  await login(ql, { email: "ql01@demo.test", password: DEMO_PASSWORD });
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912 101 202");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();
  const code = (await ql.getByRole("link", { name: "Mở đơn" }).getAttribute("href"))!.split("/").pop()!;
  await open(ql, `/ops/orders/${code}`);
  await ql.getByRole("tab", { name: "Hủy đơn" }).click();
  await ql.getByLabel("Lý do hủy (bắt buộc)").fill("Khách không gửi nữa");
  await ql.getByRole("button", { name: /Hủy đơn/ }).click();
  await expect(ql.getByTestId("order-status")).toContainText("Đã hủy");

  await c.goto(new URL(link).pathname);
  await c.waitForURL(new RegExp(`/track/${code}$`));
  await expect(c.getByRole("button", { name: "Gửi khai báo" })).toHaveCount(0);
  await expect(c.getByText("0912 101 202")).toHaveCount(0);
});
