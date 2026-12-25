import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { filterOrders, login, open, openLink, openNewOrder, signInCustomer } from "./helpers";

// Unusual things real people do on the screens: markup typed into names, a double click on submit,
// absurd amounts, a damaged or reused link, unknown codes, impossible measurements.
// Each test also fails if any page opens a JavaScript dialog (would mean typed text ran as code).
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "edge cases: Chromium + iPhone Safari");

const EVIL = `<img src=x onerror=alert(1)><script>alert(2)</script>`;

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  page.on("dialog", (d) => { throw new Error(`unexpected dialog: ${d.message()}`); });
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

const SENDER_PHONE = "0912345678";
async function newLink(ql: Page) {
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912345678");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  return (await ql.getByTestId("customer-link").textContent())!.trim();
}


test("khách: chữ có mã độc chỉ hiện như chữ; tiền thu hộ quá lớn báo lỗi dễ hiểu; bấm Gửi 2 lần vẫn chỉ 2 kiện", async ({ browser }) => {
  const ql = await as(browser, "ql01@demo.test");
  const link = await newLink(ql);

  const c = await (await browser.newContext({ ...test.info().project.use })).newPage();
  c.on("dialog", (d) => { throw new Error(`unexpected dialog on the customer page: ${d.message()}`); });
  await openLink(c, new URL(link).pathname, SENDER_PHONE);
  const code = (await c.getByTestId("order-code").textContent())!.trim();

  await declareOrder(c, {
    senderName: `Gửi ${EVIL}`, parcels: "2", weight: "6", items: [[`Áo ${EVIL}`, "2"]], receiverName: `Nhận ${EVIL} 😀`, cod: "3000000000",
  });
  await expect(c.getByText(/Tiền thu hộ tối đa/)).toBeVisible();
  await expect(c.getByText(/lỗi hệ thống|server error|Internal/i)).toHaveCount(0);

  await c.getByRole("button", { name: "Quay lại" }).click(); // step 5 → 4, where the amount is
  await c.getByLabel("Tiền thu hộ (VND, 0 nếu không)").fill("500000");
  await c.getByRole("button", { name: "Tiếp tục" }).click();
  await c.getByRole("button", { name: "Gửi khai báo" }).dblclick();
  await expect(c.getByTestId("customer-status")).toContainText("Khách đã khai");
  await c.reload();
  await expect(c.getByTestId("customer-parcels").locator("li")).toHaveCount(2);

  // Staff screens show the typed text literally. Customer details are owner-only (commit 8714322), so the
  // owner's screens are the ones that render them.
  const own = await as(browser, "owner@demo.test");
  await open(own, `/ops/orders/${code}`);
  await expect(own.getByText(/Nhận <img src=x onerror=alert\(1\)>/).first()).toBeVisible();
  await filterOrders(own, code);
  await open(own, `/print/c/order/${code}`);
  await expect(own.locator("img[src='x']")).toHaveCount(0);
  await expect(own.locator("script", { hasText: "alert(2)" })).toHaveCount(0);
});

test("khách: link bị sửa một ký tự hoặc link cũ không mở được đơn; người lạ vào khu nhân viên bị đưa về đăng nhập", async ({ browser }) => {
  const ql = await as(browser, "ql01@demo.test");
  const link = await newLink(ql);
  const path = new URL(link).pathname;
  const broken = path.slice(0, -1) + (path.endsWith("A") ? "B" : "A");

  const c = await (await browser.newContext({ ...test.info().project.use })).newPage();
  await open(c, broken);
  await expect(c.getByText("Link không hợp lệ hoặc đã hết hạn")).toBeVisible();

  // The manager makes a new link: the first one stops working.
  const code = (await ql.getByRole("link", { name: "Mở đơn" }).getAttribute("href"))!.split("/").pop()!;
  await open(ql, `/ops/orders/${code}`);
  await ql.getByRole("button", { name: "Tạo link khai báo mới" }).click();
  await expect(ql.getByTestId("customer-link")).toBeVisible();
  await open(c, path);
  await expect(c.getByText("Link không hợp lệ hoặc đã hết hạn")).toBeVisible();

  for (const url of ["/ops", "/ops/orders", `/ops/orders/${code}`, "/admin", "/partner"]) {
    await c.goto(url);
    await expect(c).toHaveURL(/\/login/);
  }
});

test("kho: mã lạ báo lỗi rõ; cân đo bằng 0 hoặc quá lớn bị từ chối; chưa có ảnh thì không niêm phong được", async ({ browser }) => {
  const kho = await as(browser, "kho01@demo.test");
  await open(kho, "/ops/scan");
  await kho.getByLabel("Mã cần quét").fill("KHONG-PHAI-MA-NAO");
  await kho.getByLabel("Mã cần quét").press("Enter");
  await expect(kho.locator(".alert, [role=alert]").filter({ hasText: /Không|không/ }).first()).toBeVisible();

  await open(kho, "/ops/boxes");
  await kho.getByRole("button", { name: "Tạo thùng mới" }).click();
  await kho.waitForURL(/\/ops\/boxes\/01-/);
  await kho.getByLabel("Cân (kg)").fill("0");
  await kho.getByLabel("Dài (cm)").fill("50");
  await kho.getByLabel("Rộng (cm)").fill("40");
  await kho.getByLabel("Cao (cm)").fill("30");
  await kho.getByRole("button", { name: "Lưu cân đo" }).click();
  await expect(kho.getByText(/Cân từ 0,01 kg/)).toBeVisible();
  await kho.getByLabel("Cân (kg)").fill("7");
  await kho.getByLabel("Dài (cm)").fill("99999");
  await kho.getByRole("button", { name: "Lưu cân đo" }).click();
  await expect(kho.getByText(/dưới 1000 cm/)).toBeVisible();

  await kho.getByLabel("Số niêm phong (seal)").fill("SEAL-1");
  await expect(kho.getByRole("button", { name: "Niêm phong thùng" })).toBeDisabled();
});

// Unit 01: a cancelled order's link goes to /track (code + sender phone), which shows the order as cancelled.
test("khách: mở link của đơn đã bị hủy được đưa sang trang tra cứu, thấy rõ đơn đã hủy, không còn ô khai", async ({ browser }) => {
  const ql = await as(browser, "ql01@demo.test");
  const link = await newLink(ql);
  const code = (await ql.getByRole("link", { name: "Mở đơn" }).getAttribute("href"))!.split("/").pop()!;
  await open(ql, `/ops/orders/${code}`);
  await ql.getByRole("tab", { name: "Hủy đơn" }).click();
  await ql.getByLabel("Lý do hủy (bắt buộc)").fill("Khách không gửi nữa");
  await ql.getByRole("button", { name: /Hủy đơn/ }).click();
  await expect(ql.getByTestId("order-status")).toContainText("Đã hủy");

  const c = await (await browser.newContext({ ...test.info().project.use })).newPage();
  await open(c, new URL(link).pathname);
  await c.waitForURL(new RegExp(`/track/${code}`));
  await expect(c.getByTestId("customer-gate")).toBeVisible(); // signed out: Google sign-in first
  await signInCustomer(c, `/track/${code}`);
  await expect(c.getByLabel("Mã đơn")).toHaveValue(code);
  await expect(c.getByRole("button", { name: "Gửi khai báo" })).toHaveCount(0);
  await c.getByLabel(/Số điện thoại/).fill(SENDER_PHONE);
  await c.getByRole("button", { name: "Xem đơn" }).click();
  await expect(c.getByText("Đơn này đã bị hủy")).toBeVisible();
  await expect(c.getByText(/Kho đã bắt đầu kiểm/)).toHaveCount(0);
  await expect(c.getByRole("button", { name: "Gửi khai báo" })).toHaveCount(0);
});
