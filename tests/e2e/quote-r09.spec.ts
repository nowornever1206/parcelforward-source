import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { quoteAndAccept } from "./quote";

// Plan 09 through the screens: the customer chooses to bring the goods, ticks goods with rules, gets a quote,
// accepts it with the terms; the counter staff take the goods with the customer's QR; the bill shows no
// personal data.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "multi-role: Chromium + iPhone Safari");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("khách tự mang tới: báo giá → khách đồng ý điều khoản → kho nhận tại quầy → bill không có thông tin cá nhân", async ({ browser, page: c }) => {
  // Safari on iPhone is emulated by Playwright's Windows WebKit, several times slower than a phone with these
  // many browsers open at once: give it room so a time-out is not mistaken for a broken step.
  test.setTimeout(test.info().project.name.includes("safari") ? 3 * 180_000 : 180_000);
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912777888");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();

  await openLink(c, new URL(link).pathname, "0912777888");
  const code = (await c.getByTestId("order-code").textContent())!.trim();
  await declareOrder(c, { stopAt: 3 });
  await expect(c.getByRole("heading", { name: "Hàng không nhận gửi" })).toBeVisible();
  await expect(c.getByTestId("goods-rules")).toContainText("Ma túy");
  await c.getByLabel(/Pin, sạc dự phòng/).check();
  await expect(c.getByText(/sạc từ 30% trở xuống/)).toBeVisible();
  await declareOrder(c, {
    weight: "4", items: [["Sạc dự phòng", "1"]], special: [/Pin, sạc dự phòng/], sendMode: "Tự mang tới", senderName: "Lê Văn Mang", senderStreet: "5 Hàng Bài",
    receiverName: "Phạm Thị Đến", receiverPhone: "0909555666", street: "8 Nguyễn Huệ",
  });
  await expect(c.getByTestId("customer-status")).toContainText("chờ đại lý báo giá");
  await expect(c.getByTestId("quote-estimate")).toBeVisible();
  await expect(c.getByTestId("pickup-pin")).toHaveCount(0);

  await open(ql, `/ops/orders/${code}`);
  await expect(ql.getByTestId("special-goods")).toContainText("Pin");
  const pin = await quoteAndAccept(ql, c, code, "95000");
  await expect(c.getByTestId("customer-status")).toContainText("mang hàng tới đại lý");

  // The driver may not take it; the counter staff do.
  const kho = await as(browser, "kho01@demo.test");
  await open(kho, "/ops/scan");
  await kho.getByLabel("Mã cần quét").fill(`PK:${code}:${pin}`);
  await kho.getByLabel("Mã cần quét").press("Enter");
  await kho.waitForURL(new RegExp(`/ops/pickup/${code}`));
  await expect(kho.getByRole("heading", { name: /Nhận hàng tại quầy/ })).toBeVisible();
  await kho.getByLabel("Quét tem kiện").fill(`${code}-P1`);
  await kho.getByLabel("Quét tem kiện").press("Enter");
  await kho.getByRole("button", { name: "Xác nhận đã nhận đủ 1 kiện" }).click();
  await kho.waitForURL(new RegExp(`/ops/orders/${code}$`));
  await expect(kho.getByTestId("order-status")).toContainText("Đã về kho đại lý");

  // Bill: codes and money, no name / phone / address.
  await open(kho, `/print/c/bill/${code}`);
  const bill = kho.getByTestId("bill");
  await expect(bill).toContainText(code);
  await expect(bill).toContainText("95.000");
  for (const pii of ["Lê Văn Mang", "0912777888", "Hàng Bài", "Phạm Thị Đến", "0909555666", "Nguyễn Huệ"]) await expect(bill).not.toContainText(pii);

  await open(c, "/dieu-khoan-dich-vu");
  await expect(c.getByTestId("terms-version")).toContainText("Phiên bản 1");
});
