import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { filterOrders, login, open, openNewOrder } from "./helpers";

// C3: the owner finds a sender by phone, downloads their data, and erases it once the order is closed.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "privacy: Chromium + iPhone Safari");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("C3: owner exports and erases a sender; in-progress orders are refused; old phone is gone", async ({ browser }) => {
  const phone = `0914${String(Date.now()).slice(-6)}`;
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill(phone);
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = ql.getByRole("link", { name: "Mở đơn" });
  await expect(link).toBeVisible();
  const code = (await link.getAttribute("href"))!.split("/").pop()!;

  // Manager cannot open the page.
  await ql.goto("/ops/privacy");
  await expect(ql.getByLabel("Số điện thoại người gửi")).toHaveCount(0);

  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/privacy");
  await owner.getByLabel("Số điện thoại người gửi").fill(phone);
  await owner.getByRole("button", { name: "Tìm" }).click();
  await expect(owner.getByTestId("privacy-orders")).toContainText(code);
  await expect(owner.getByTestId("privacy-orders")).toContainText("đang xử lý");
  await expect(owner.getByRole("button", { name: "Xóa dữ liệu" })).toBeDisabled();

  const download = owner.waitForEvent("download");
  await owner.getByRole("button", { name: "Tải dữ liệu (JSON)" }).click();
  const file = await download;
  const body = await (await file.createReadStream()).toArray();
  const json = JSON.parse(Buffer.concat(body).toString("utf8"));
  expect(json.orders[0]).toMatchObject({ code, sender: { phone } });

  // Close the order, then erase.
  await open(owner, `/ops/orders/${code}`);
  await owner.getByRole("tab", { name: "Hủy đơn" }).click();
  await owner.getByLabel("Lý do hủy (bắt buộc)").fill("Khách xin xóa dữ liệu");
  await owner.getByRole("button", { name: "Hủy đơn" }).click();
  await expect(owner.getByText("Đơn đã hủy")).toBeVisible();

  await open(owner, "/ops/privacy");
  await owner.getByLabel("Số điện thoại người gửi").fill(phone);
  await owner.getByRole("button", { name: "Tìm" }).click();
  await owner.getByRole("button", { name: "Xóa dữ liệu" }).click();
  await owner.getByRole("button", { name: /Xác nhận xóa/ }).click();
  await expect(owner.getByText(/Đã xóa dữ liệu 1 đơn/)).toBeVisible();

  await open(owner, `/ops/orders/${code}`);
  await expect(owner.getByTestId("order-code")).toHaveText(code);
  await expect(owner.locator("main")).not.toContainText(phone);
  await filterOrders(owner, phone);
  await expect(owner.getByRole("link", { name: code })).toHaveCount(0);
});
