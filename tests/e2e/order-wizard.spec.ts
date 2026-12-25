import { expect, test } from "@playwright/test";
import { declareOrder, field } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";

// The 5-step customer declaration (OrderWizard): errors under the fields, back keeps what was typed,
// the route can change from domestic to international, and a foreign postcode is checked against its format.
test.skip(({ viewport }) => (viewport?.width ?? 1000) < 1000, "desktop only");

test("wizard: field errors on step 1, back keeps values and switches to Quốc tế, bad US ZIP is refused", async ({ browser, page: c }) => {
  const ql = await (await browser.newContext({ ...test.info().project.use })).newPage();
  await login(ql, { email: "ql01@demo.test", password: DEMO_PASSWORD });
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912 404 505");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();

  await openLink(c, new URL(link).pathname, "0912 404 505");
  await expect(c.getByRole("heading", { name: /^Bước 1\/5/ })).toBeVisible();
  await c.getByLabel("Họ tên người gửi").fill("");
  await c.getByLabel("SĐT người gửi").fill("");
  await c.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(c.getByText("Nhập họ tên của bạn.")).toBeVisible();
  await expect(c.getByText(/Nhập số điện thoại Việt Nam/)).toBeVisible();
  await expect(c.getByRole("heading", { name: /^Bước 1\/5/ })).toBeVisible();

  await c.getByLabel("SĐT người gửi").fill("0912 404 505");
  await declareOrder(c, { senderName: "Nguyễn Văn Lùi", province: "Đà Nẵng", stopAt: 3 });
  await field(c, "Số kiện").fill("2");
  await c.getByRole("button", { name: "Quay lại" }).click();
  await expect(c.getByRole("heading", { name: /^Bước 2\/5/ })).toBeVisible();
  await expect(c.getByRole("radio", { name: /^Trong nước/ })).toHaveAttribute("aria-checked", "true");
  await expect(c.getByLabel("Tỉnh/thành nhận hàng")).toHaveValue("Đà Nẵng");
  await c.getByRole("button", { name: "Quay lại" }).click();
  await expect(c.getByLabel("Họ tên người gửi")).toHaveValue("Nguyễn Văn Lùi");
  await c.getByRole("button", { name: "Tiếp tục" }).click();

  await c.getByRole("radio", { name: /^Quốc tế/ }).click();
  await c.getByLabel("Nước nhận hàng").selectOption("US");
  await c.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(field(c, "Số kiện")).toHaveValue("2");

  await declareOrder(c, { stopAt: 4, intl: { country: "US" } });
  await expect(c.getByTestId("intl-receiver")).toBeVisible();
  await expect(field(c, "Bang")).toBeVisible();
  await c.getByLabel("Họ tên người nhận").fill("John Tran");
  await c.getByLabel("SĐT người nhận").fill("408 555 0100");
  await field(c, "Số nhà, tên đường").fill("100 Main St");
  await c.getByLabel("Thành phố").fill("San Jose");
  await field(c, "Bang").selectOption("CA");
  await c.getByLabel("Mã ZIP").fill("1234");
  await c.getByLabel("Tổng giá trị hàng (USD)").fill("120");
  await c.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(c.getByText(/Mã bưu chính chưa đúng mẫu/)).toBeVisible();
  await expect(c.getByRole("heading", { name: /^Bước 4\/5/ })).toBeVisible();
});
