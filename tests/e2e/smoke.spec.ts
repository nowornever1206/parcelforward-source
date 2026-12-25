import { expect, test } from "@playwright/test";
import { open, signInCustomer, visible } from "./helpers";

// Public screens load without a script error.
for (const route of ["/", "/track", "/login", "/design"]) {
  test(`loads ${route} without errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const response = await page.goto(route);
    expect(response?.ok()).toBe(true);
    await expect(page.locator("h1").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("a signed-out visitor sees only the Google sign-in on tracking pages and the home customer tab", async ({ page }) => {
  for (const path of ["/track", "/track/ABCD-EFGH-J", "/tao-don"]) {
    await open(page, path);
    await expect(page.getByTestId("customer-gate")).toBeVisible();
    await expect(page.getByLabel("Mã đơn")).toHaveCount(0);
    await expect(page.getByLabel("Số điện thoại người gửi")).toHaveCount(0);
  }
  // The staff sign-in page has nothing for customers.
  await open(page, "/login");
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByTestId("google-signin")).toHaveCount(0);
});

test("an order page without proof of access asks for the code and sender phone", async ({ page }) => {
  await signInCustomer(page, "/track/ABCD-EFGH-J");
  await expect(page.getByText("hãy nhập lại mã đơn và số điện thoại người gửi")).toBeVisible();
  await expect(page.getByLabel("Mã đơn")).toHaveValue("ABCD-EFGH-J");
});

test("the language switch changes the page text", async ({ page }) => {
  await open(page, "/login");
  await expect(page.getByText("Nhân viên & quản trị").first()).toBeVisible();
  await visible(page.getByRole("button", { name: "EN" })).click();
  await expect(page.getByText("Staff & admin").first()).toBeVisible();
});

// Unit 01: the legacy /ship/new wizard is retired (redirected). Kept, not run.
test.skip("the wizard shows errors for missing fields and uses the live rates", async ({ page }) => {
  await open(page, "/ship/new");
  await visible(page.getByRole("button", { name: "Tiếp tục" })).click();
  await expect(page.getByText("Vui lòng nhập thông tin này.").first()).toBeVisible();
  await page.getByLabel("Nước nhận").selectOption({ label: "Hoa Kỳ" });
  await page.getByLabel(/Cân nặng ước tính/).fill("2,4");
  await page.getByLabel("Dài").fill("30");
  await page.getByLabel("Rộng").fill("20");
  await page.getByLabel("Cao").fill("15");
  // actual 2.4 kg vs volumetric 1.8 kg: 2.4 rounds up to 2.5 kg (A-04)
  await expect(page.getByLabel("Báo giá ước tính").getByText("2,5 kg").first()).toBeVisible();
});
