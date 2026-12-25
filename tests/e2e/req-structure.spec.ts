import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { filterOrders, login, open, openNewOrder } from "./helpers";

// Requirement map (plan 08 §3), branches "Cấu trúc 3 tầng" and "Mã thùng": rows already built
// ("Có") that had no E2E yet. Each run creates its own orders/boxes, so it is safe on a shared DB.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "requirement map: Chromium + iPhone Safari");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

// Manager creates an order for their own agency; returns its code (read from the customer link).
async function newOrder(browser: Browser, manager: Page, phone: string): Promise<string> {
  await open(manager, "/ops/orders");
  await openNewOrder(manager);
  await manager.getByLabel("SĐT người gửi").fill(phone);
  await manager.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await manager.getByTestId("customer-link").textContent())!.trim();
  const ctx = await browser.newContext({ ...test.info().project.use });
  const customer = await ctx.newPage();
  await open(customer, new URL(link).pathname);
  const code = (await customer.getByTestId("order-code").textContent())!.trim();
  await ctx.close();
  return code;
}

async function newBox(page: Page): Promise<{ code: string; ext: string }> {
  await open(page, "/ops/boxes");
  await page.getByRole("button", { name: "Tạo thùng mới" }).click();
  await page.waitForURL(/\/ops\/boxes\/01-[2-9A-HJ-NP-Z]{8}$/);
  return {
    code: (await page.getByTestId("box-code").textContent())!.trim(),
    ext: (await page.getByTestId("box-ext").textContent())!.trim(),
  };
}

test("3 tầng: chủ hệ thống thấy đơn của 2 đại lý; đại lý 02 mở đơn của 01 → không tìm thấy", async ({ browser }) => {
  const ql01 = await as(browser, "ql01@demo.test");
  const ql02 = await as(browser, "ql02@demo.test");
  const code01 = await newOrder(browser, ql01, "0911000001");
  const code02 = await newOrder(browser, ql02, "0911000002");

  const owner = await as(browser, "owner@demo.test");
  for (const [code, agency] of [[code01, "ĐL 01"], [code02, "ĐL 02"]]) {
    await filterOrders(owner, code);
    const row = owner.locator("tr, .c-order-card", { hasText: code }).filter({ visible: true });
    await expect(row).toBeVisible();
    await expect(row).toContainText(agency);
  }

  // Agency 02 neither lists nor opens agency 01's order.
  await filterOrders(ql02, code01);
  await expect(ql02.locator("tr, .c-order-card", { hasText: code01 }).filter({ visible: true })).toHaveCount(0);
  await open(ql02, `/ops/orders/${code01}`);
  await expect(ql02.getByText("Không tìm thấy đơn, hoặc đơn không thuộc đại lý của bạn.")).toBeVisible();
  await expect(ql02.getByText("0911000001")).toHaveCount(0);
});

test("Mã thùng: đại lý 02 quét thùng của 01 → bị từ chối; tem thùng chỉ có mã, không có khách/hàng/đại lý", async ({ browser }) => {
  const kho01 = await as(browser, "kho01@demo.test");
  const box = await newBox(kho01);

  const kho02 = await as(browser, "kho02@demo.test");
  for (const scanned of [box.code, box.ext]) {
    await open(kho02, "/ops/scan");
    const input = kho02.getByLabel("Mã cần quét");
    await input.fill(scanned);
    await input.press("Enter");
    // Either the scanner refuses, or it routes to the box page which refuses.
    await expect(
      kho02.getByText(/Không nhận ra mã này, hoặc mã không thuộc đại lý của bạn\.|Không tìm thấy thùng, hoặc thùng không thuộc đại lý\/chuyến của bạn\./),
    ).toBeVisible();
    await expect(kho02.getByTestId("box-code")).toHaveCount(0);
  }

  // Label: external code + route/parcels/seal lines only.
  await open(kho01, `/print/c/box/${box.code}`);
  const label = kho01.locator(".label");
  await expect(label).toContainText(box.ext);
  const text = (await label.innerText()).trim();
  for (const forbidden of [box.code, "Đại lý", "ĐL 0", "Người gửi", "Người nhận", "SĐT", "Địa chỉ", "Thu hộ", "Kho ĐL01"]) {
    expect(text, `tem thùng không được có "${forbidden}"`).not.toContain(forbidden);
  }
  const lines = text.split("\n").map((s) => s.trim()).filter(Boolean);
  for (const line of lines) expect(line).toMatch(new RegExp(`^(${box.ext}|Tuyến: .+|\\d+ kiện.*|Seal: .+)$`));
});
