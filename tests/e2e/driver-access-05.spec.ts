import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { filterOrders, login, open, openLink, visible, openNewOrder } from "./helpers";
import { pickOnlyOrderParcels, quoteAndAccept } from "./quote";

// Unit 05: the driver finds a ready pickup in "Đơn chờ lấy" on the dashboard, opens it (no customer card), takes
// it with the 6-digit code, and then the order drops out of their view once the warehouse confirms.
test.skip(({ browserName }) => browserName !== "chromium", "multi-role flow: Chromium only");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

async function scan(page: Page, label: string, code: string) {
  const box = page.getByLabel(label);
  await box.fill(code);
  await box.press("Enter");
}

test("driver: Đơn chờ lấy → pickup by 6-digit code → access ends after the warehouse confirms", async ({ browser, page: customer }) => {
  test.setTimeout(240_000);
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912345605");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();

  await openLink(customer, new URL(link).pathname, "0912345605");
  const code = (await customer.getByTestId("order-code").textContent())!.trim();
  await declareOrder(customer, {
    items: [["Ấm trà", "1"]], senderName: "Lê Thị Bảomật", senderStreet: "9 Ngõ Kínđáo",
    receiverName: "Phạm Văn Ẩndanh", receiverPhone: "0909888777", province: "Đà Nẵng", street: "21 Đường Riêngtư",
  });
  await expect(customer.getByTestId("customer-status")).toContainText("Khách đã khai");
  const pin = await quoteAndAccept(ql, customer, code);
  // Unit 06: the order list names the quote step from the server.
  await filterOrders(ql, code);
  await expect(visible(ql.getByText("Khách đã chốt, chờ tài xế lấy"))).toBeVisible(); // table on web, cards on phones
  const parcel = `${code}-P1`;

  // Driver: the order is in "Đơn chờ lấy"; its page shows no customer data.
  const tx = await as(browser, "tx01@demo.test");
  await open(tx, "/ops");
  await expect(tx.getByRole("heading", { name: /Đơn chờ lấy/ })).toBeVisible();
  // Unit 06: the driver was told in the app, with the code and count only.
  await expect(tx.getByTestId("notifications")).toContainText(`Đơn ${code} chờ lấy hàng: 1 kiện`);
  await tx.getByTestId("pickup-queue").getByRole("link", { name: code }).click();
  await tx.waitForURL(new RegExp(`/ops/orders/${code}$`));
  await expect(tx.getByRole("heading", { name: "Người gửi → người nhận" })).toHaveCount(0);
  const text = await tx.locator("main").innerText();
  for (const secret of ["Bảomật", "Kínđáo", "Ẩndanh", "888777", "Riêngtư", "Đà Nẵng", "Đã ẩn"]) expect(text).not.toContain(secret);

  // Pickup with the 6 digits typed by hand.
  await tx.getByRole("link", { name: "Nhận hàng từ khách" }).click();
  await tx.waitForURL(new RegExp(`/ops/pickup/${code}`));
  await tx.getByLabel("Mã nhận hàng (6 số trên điện thoại khách)").fill(pin);
  await scan(tx, "Quét tem kiện", parcel);
  await tx.getByRole("button", { name: "Xác nhận đã nhận đủ 1 kiện" }).click();
  await tx.waitForURL(/\/ops$/);
  await expect(tx.getByTestId("pickup-queue").getByRole("link", { name: code })).toHaveCount(0);

  // Driver → agency handover; the warehouse confirms; the driver loses the order.
  await open(tx, "/ops/handovers/new");
  await pickOnlyOrderParcels(tx, code);
  await tx.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
  await tx.waitForURL(/\/ops\/handovers\/\d+$/);
  const hoId = tx.url().split("/").pop()!;

  const kho = await as(browser, "kho01@demo.test");
  await open(kho, `/ops/handovers/${hoId}`);
  await scan(kho, "Mã cần nhận", parcel);
  await expect(kho.getByText(`Đã nhận ${parcel}`)).toBeVisible();
  await kho.getByRole("button", { name: "Xác nhận bàn giao" }).click();
  await expect(kho.getByTestId("handover-status")).toContainText("Đã xác nhận");

  await open(tx, `/ops/orders/${code}`);
  await expect(tx.getByText("Không tìm thấy đơn, hoặc đơn không thuộc đại lý của bạn.")).toBeVisible();
});
