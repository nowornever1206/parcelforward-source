import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { filterOrders, login, open, openNewOrder } from "./helpers";

// Owner / manager administration screens of the consolidation area (plan 07: B1, B2, G1).
// The shared sample route keeps its price so the long consolidation journey running alongside is not affected.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "admin screens: Chromium + iPhone Safari");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("B1: owner confirms the route price (sample label goes away), adds and disables a route", async ({ browser }) => {
  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/routes");
  const sample = owner.getByTestId("route-HN-HCM");
  // The database is shared by every device profile: only the first run sees the sample label.
  await expect(sample).toBeVisible();
  await owner.getByRole("button", { name: "Sửa HN-HCM" }).click();
  await expect(owner.getByLabel("Giá gom (VND/kg)")).toHaveValue("10000");
  await owner.getByRole("button", { name: "Lưu giá" }).click();
  await expect(owner.getByText(/Đã lưu giá tuyến HN-HCM|Không có gì thay đổi/)).toBeVisible();
  await expect(sample).not.toContainText("Giá mẫu");

  const code = `ZZ-${Date.now() % 100000}`; // sorts after HN-HCM, so other journeys keep their default route
  await owner.getByLabel("Mã tuyến").fill(code);
  await owner.getByLabel("Tên tuyến mới").fill("Tuyến thử E2E");
  await owner.getByLabel("Giá gom tuyến mới (VND/kg)").fill("8000");
  await owner.getByRole("button", { name: "Thêm tuyến" }).click();
  const added = owner.getByTestId(`route-${code}`);
  await expect(added).toContainText("8.000 ₫/kg");
  await owner.getByRole("button", { name: `Tắt ${code}` }).click();
  await expect(added).toContainText("Đã tắt");
});

test("G1: staff see an order only once the manager assigns it to them", async ({ browser }) => {
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912777888");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = ql.getByRole("link", { name: "Mở đơn" });
  await expect(link).toBeVisible();
  const code = (await link.getAttribute("href"))!.split("/").pop()!;

  const kho = await as(browser, "kho01@demo.test");
  await filterOrders(kho, code);
  await expect(kho.getByRole("link", { name: code })).toHaveCount(0);
  await open(kho, `/ops/orders/${code}`);
  await expect(kho.getByText("Không tìm thấy đơn")).toBeVisible();

  await open(ql, `/ops/orders/${code}`);
  await expect(ql.getByTestId("assignee")).toContainText("Chưa giao riêng");
  await ql.getByLabel("Nhân viên phụ trách").selectOption({ label: "Kho ĐL01" });
  await ql.getByRole("button", { name: "Giao đơn" }).click();
  await expect(ql.getByTestId("assignee")).toContainText("Đang giao cho: Kho ĐL01");

  await open(kho, "/ops/orders");
  await expect(kho.getByRole("link", { name: code })).toBeVisible();
  await open(kho, `/ops/orders/${code}`);
  await expect(kho.getByTestId("order-code")).toHaveText(code);
});

test("B2: owner changes a time threshold; descriptions and defaults are shown; the value is kept", async ({ browser }) => {
  test.slow(); // each save asks for a fresh TOTP code; owner codes are one per 30 s across workers
  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/settings");
  const field = owner.getByLabel("Chờ khách khai (giờ)");
  await expect(field).toHaveValue("48");
  await expect(owner.getByText(/khách chưa khai quá số giờ này.*Mặc định: 48 giờ/)).toBeVisible();
  await field.fill("36");
  await owner.getByRole("button", { name: "Lưu cài đặt" }).click();
  await expect(owner.getByText("Đã lưu cài đặt. Áp dụng ngay.")).toBeVisible({ timeout: 90_000 }); // step-up waits for a free TOTP step
  await open(owner, "/ops/settings");
  await expect(owner.getByLabel("Chờ khách khai (giờ)")).toHaveValue("36");
  // Put the default back so the next device profile (same database) starts from 48.
  await owner.getByLabel("Chờ khách khai (giờ)").fill("48");
  await owner.getByRole("button", { name: "Lưu cài đặt" }).click();
  await expect(owner.getByText("Đã lưu cài đặt. Áp dụng ngay.")).toBeVisible({ timeout: 90_000 }); // step-up waits for a free TOTP step
});
