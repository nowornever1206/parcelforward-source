import { expect, test } from "@playwright/test";
import { ADMIN, STAFF } from "./env";
import { createOrder, login, open, signInCustomer, uniquePhone, visible } from "./helpers";

// Unit 01: the legacy /ship/new, /wh and /admin screens are retired (redirected to /ops). Kept, not run.
test.skip(true, "legacy single-warehouse screens retired by unit 01");

// The original client requirement, end to end on a real database:
// customer creates an order -> warehouse receives, inspects, measures, records the packing video,
// finalizes the official price -> customer confirms the new price -> admin verifies and records
// payment -> warehouse dispatches with carrier + tracking -> admin completes -> customer sees it.
// Runs on every device profile (phone, tablet, computer); each run creates its own order.
test("full order journey from creation to completion", async ({ browser, page }) => {
  const order = await createOrder(page, uniquePhone());
  await expect(page.locator(".qr svg")).toBeVisible(); // real QR of the order code

  // The browser that created the order can open it straight away.
  await page.getByRole("link", { name: "Tra cứu đơn" }).click();
  await expect(page.getByTestId("order-code")).toHaveText(order.code);
  await expect(page.getByText("Đã tạo").first()).toBeVisible();

  // ---------- warehouse ----------
  const staffCtx = await browser.newContext({ ...test.info().project.use });
  const wh = await staffCtx.newPage();
  await login(wh, STAFF);
  await expect(wh).toHaveURL(/\/wh$/);
  await wh.getByLabel("Tìm đơn").fill(order.code);
  await wh.getByLabel("Tìm đơn").press("Enter");
  await wh.waitForURL(new RegExp(`/wh/orders/${order.code}$`));

  await wh.getByRole("button", { name: "Xác nhận đã nhận 1 kiện" }).click();
  await wh.getByRole("button", { name: "Bắt đầu kiểm" }).click();
  await wh.getByRole("button", { name: "Đánh dấu tất cả còn lại là đúng" }).click();
  await expect(wh.getByText("Đã kiểm 1/1")).toBeVisible();

  await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
  // Measured 10 kg, 50x40x40 cm -> volumetric 16 kg -> tier 395 000/kg -> 6 320 000 + 120 000.
  await wh.getByLabel("Cân thực").fill("10");
  await wh.getByLabel("Dài").fill("50");
  await wh.getByLabel("Rộng").fill("40");
  await wh.getByLabel("Cao").fill("40");
  await wh.getByRole("button", { name: "Lưu số đo" }).click();
  await expect(wh.getByRole("button", { name: "Đã lưu số đo" })).toBeVisible();

  // Packing video attached to the order (file chooser path; in-app recording needs a real camera).
  await wh.locator('input[type=file][accept="video/*"]').setInputFiles({ name: "pack.webm", mimeType: "video/webm", buffer: Buffer.from("1a45dfa3e2e-pack-video", "utf8") });
  await expect(wh.getByText("1 video đóng gói")).toBeVisible();

  await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
  await expect(wh.getByTestId("official-price")).toHaveText(/6\.440\.000/);
  await wh.getByRole("button", { name: "Chốt xử lý kho" }).click();
  await wh.getByRole("dialog").getByRole("button", { name: "Chốt xử lý kho" }).click();
  await expect(wh.getByText(/Đã chốt\. Giá chính thức 6\.440\.000.*chờ khách xác nhận/)).toBeVisible();

  // ---------- customer confirms from another device (code + sender phone) ----------
  const custCtx = await browser.newContext({ ...test.info().project.use });
  const cust = await custCtx.newPage();
  await signInCustomer(cust, "/track");
  await cust.getByLabel("Mã đơn").fill(order.code);
  await cust.getByLabel("Số điện thoại người gửi").fill("0999999999");
  await cust.getByRole("button", { name: "Xem đơn" }).click();
  await expect(cust.getByText("Không tìm thấy đơn khớp")).toBeVisible(); // neutral message, no hint
  await cust.getByLabel("Số điện thoại người gửi").fill(order.phone);
  await cust.getByRole("button", { name: "Xem đơn" }).click();
  await cust.waitForURL(new RegExp(`/track/${order.code}$`));
  await expect(cust.getByRole("heading", { name: "Cần bạn xác nhận giá mới" })).toBeVisible();
  await cust.getByRole("button", { name: "Xác nhận giá mới" }).click();
  await cust.getByRole("dialog").getByRole("button", { name: "Xác nhận giá mới" }).click();
  await expect(cust.getByText("Bạn đã xác nhận giá")).toBeVisible();

  // ---------- admin verifies the confirmation and records payment ----------
  const adminCtx = await browser.newContext({ ...test.info().project.use });
  const ad = await adminCtx.newPage();
  await login(ad, ADMIN);
  await expect(ad).toHaveURL(/\/admin$/);
  await open(ad, `/admin/orders/${order.code}`);
  await ad.getByRole("button", { name: "Đã xác minh" }).click();
  await expect(ad.getByText("Đã xác minh xác nhận của khách.")).toBeVisible();
  await ad.getByRole("tab", { name: "Thanh toán & gửi đi" }).click();
  await ad.getByRole("button", { name: "Ghi nhận thanh toán" }).click();
  await ad.getByRole("dialog").getByLabel("Số tiền (VND)").fill("6440000");
  await ad.getByRole("dialog").getByLabel("Mã tham chiếu").fill("CK-E2E");
  await ad.getByRole("dialog").getByRole("button", { name: "Ghi nhận" }).click();
  await expect(ad.getByText("Đã trả đủ").first()).toBeVisible();

  // ---------- warehouse dispatches ----------
  await open(wh, `/wh/orders/${order.code}`);
  await wh.getByLabel("Hãng vận chuyển").fill("DHL Express");
  await wh.getByLabel("Mã vận đơn (tracking)").fill(`E2E${order.code.replace(/-/g, "")}`);
  await wh.getByRole("button", { name: "Lưu thông tin vận chuyển" }).click();
  await expect(wh.getByRole("button", { name: "Đã lưu vận chuyển" })).toBeVisible();
  await wh.getByRole("button", { name: "Đánh dấu đã gửi" }).click();
  await wh.getByRole("dialog").getByRole("button", { name: "Đã gửi" }).click();
  await expect(wh.getByText("Đã đánh dấu đơn là Đã gửi đi.")).toBeVisible();

  // ---------- admin completes ----------
  await open(ad, `/admin/orders/${order.code}`);
  await ad.getByRole("button", { name: "Hoàn tất đơn" }).click();
  await ad.getByRole("dialog").getByRole("button", { name: "Hoàn tất" }).click();
  await expect(ad.getByRole("button", { name: "Hoàn tất đơn" })).toHaveCount(0);
  await ad.getByRole("tab", { name: "Lịch sử" }).click();
  await expect(ad.getByText("Đánh dấu đã gửi")).toBeVisible();

  // ---------- customer sees the result ----------
  await cust.reload();
  await cust.waitForSelector('html[data-hydrated="true"]');
  await expect(cust.getByText("DHL Express")).toBeVisible();
  await expect(cust.getByText(`E2E${order.code.replace(/-/g, "")}`)).toBeVisible();
  await expect(cust.locator(".status-lg").first()).toContainText("Hoàn tất");

  await Promise.all([staffCtx.close(), custCtx.close(), adminCtx.close()]);
});

test("finalizing is blocked while a blocking incident is open, until an admin closes it", async ({ browser, page }) => {
  const order = await createOrder(page, uniquePhone());
  const staffCtx = await browser.newContext({ ...test.info().project.use });
  const wh = await staffCtx.newPage();
  await login(wh, STAFF);
  await open(wh, `/wh/orders/${order.code}`);
  await wh.getByRole("button", { name: "Xác nhận đã nhận 1 kiện" }).click();
  await wh.getByRole("button", { name: "Bắt đầu kiểm" }).click();
  // Item missing -> note required -> blocking incident
  await wh.getByRole("button", { name: "Thiếu" }).click();
  await wh.getByLabel("Ghi chú sai lệch (bắt buộc)").fill("Thiếu 1 áo");
  await wh.getByRole("button", { name: "Lưu kết quả" }).click();
  await expect(wh.getByText(/Sự cố đang mở \(1\)/)).toBeVisible();

  await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
  await wh.getByLabel("Cân thực").fill("2");
  await wh.getByLabel("Dài").fill("30");
  await wh.getByLabel("Rộng").fill("20");
  await wh.getByLabel("Cao").fill("15");
  await wh.getByRole("button", { name: "Lưu số đo" }).click();
  await expect(wh.getByRole("button", { name: "Đã lưu số đo" })).toBeVisible();
  await wh.locator('input[type=file][accept="video/*"]').setInputFiles({ name: "pack.webm", mimeType: "video/webm", buffer: Buffer.from("pack-video-2", "utf8") });
  await expect(wh.getByText("1 video đóng gói")).toBeVisible();
  await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
  await expect(wh.getByText("Có sự cố đang chặn")).toBeVisible();
  await expect(wh.getByRole("button", { name: "Chốt xử lý kho" })).toBeDisabled();

  // Admin closes the incident; small difference (same size as declared) -> no confirmation needed.
  const adminCtx = await browser.newContext({ ...test.info().project.use });
  const ad = await adminCtx.newPage();
  await login(ad, ADMIN);
  await open(ad, `/admin/orders/${order.code}`);
  await ad.getByRole("tab", { name: /Sự cố/ }).click();
  await ad.getByRole("button", { name: "Đóng sự cố" }).click();
  await ad.getByRole("dialog").getByLabel("Cách giải quyết").fill("Khách xác nhận gửi thiếu, đồng ý gửi tiếp");
  await ad.getByRole("dialog").getByRole("button", { name: "Đóng sự cố" }).click();
  await expect(ad.getByText("Đã đóng")).toBeVisible();

  await open(wh, `/wh/orders/${order.code}`);
  await visible(wh.getByRole("button", { name: "Bước tiếp" })).click(); // measure -> price
  await wh.getByRole("button", { name: "Chốt xử lý kho" }).click();
  await wh.getByRole("dialog").getByRole("button", { name: "Chốt xử lý kho" }).click();
  await expect(wh.getByText(/Đã chốt. Giá chính thức 1.160.000/)).toBeVisible();
  await Promise.all([staffCtx.close(), adminCtx.close()]);
});

test("roles: guests go to sign-in, staff cannot open admin screens", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/wh/orders");
  await expect(page).toHaveURL(/\/login$/);
  await login(page, STAFF);
  await page.goto("/admin/pricing");
  await expect(page).toHaveURL(/\/wh$/);
});

test("sign-in with a wrong password shows one neutral message", async ({ page }) => {
  await open(page, "/login");
  await page.getByLabel("Email").fill(STAFF.email);
  await page.getByLabel("Mật khẩu").fill("wrong-password-123");
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});
