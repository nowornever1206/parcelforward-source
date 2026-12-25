import { expect, test } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openNewOrder, signInCustomer } from "./helpers";

// Customer signed in with Google tracks a consolidation order: order code + sender phone on /track.
test("khách đăng nhập Google rồi tra cứu đơn gom bằng mã đơn + SĐT người gửi", async ({ browser, page: c }) => {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const ql = await ctx.newPage();
  await login(ql, { email: "ql01@demo.test", password: DEMO_PASSWORD });
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912 444 555");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const code = (await ql.getByRole("link", { name: "Mở đơn" }).getAttribute("href"))!.split("/").pop()!;

  await open(c, "/track");
  await expect(c.getByTestId("customer-gate")).toBeVisible(); // signed out: no form
  await expect(c.getByLabel("Mã đơn")).toHaveCount(0);
  await signInCustomer(c, "/track");
  await c.getByLabel("Mã đơn").fill(code);
  await c.getByLabel(/Số điện thoại/).fill(`098${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`);
  await c.getByRole("button", { name: "Xem đơn" }).click();
  await expect(c.getByText(/Không tìm thấy đơn khớp/)).toBeVisible();

  await c.getByLabel(/Số điện thoại/).fill("0912444555");
  await c.getByRole("button", { name: "Xem đơn" }).click();
  await c.waitForURL(new RegExp(`/track/${code}`));
  await expect(c.getByTestId("order-code")).toHaveText(code);
  await expect(c.getByTestId("track-status")).toContainText("Chờ bạn khai thông tin hàng");
  await expect(c.getByText("Đơn của bạn đang ở đâu")).toBeVisible();
});
