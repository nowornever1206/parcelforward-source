import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";

// C2 (plan 07): the customer must tick the policy consent and the prohibited-goods commitment;
// the agency sees when and which policy version. Each run creates its own order (shared DB safe).

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("declaration needs both ticks; consent shows on the ops order page", async ({ browser, page: customer }) => {
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912000222");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();

  await openLink(customer, new URL(link).pathname, "0912000222");
  const code = (await customer.getByTestId("order-code").textContent())!.trim();
  await declareOrder(customer, { tick: false, submit: false });
  await expect(customer.getByRole("link", { name: "chính sách xử lý dữ liệu cá nhân", exact: true })).toHaveAttribute("href", "/chinh-sach-du-lieu");

  await customer.getByLabel(/Tôi cam kết/).check();
  await customer.getByRole("button", { name: "Gửi khai báo" }).click();
  await expect(customer.getByText("Cần đồng ý để gửi.")).toBeVisible();
  await expect(customer.getByTestId("customer-status")).not.toContainText("Khách đã khai");

  await customer.getByLabel(/Tôi đồng ý/).check();
  await customer.getByRole("button", { name: "Gửi khai báo" }).click();
  await expect(customer.getByTestId("customer-status")).toContainText("Khách đã khai");

  await open(ql, `/ops/orders/${code}`);
  await expect(ql.getByTestId("consent")).toContainText("phiên bản 1");
});
