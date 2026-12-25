import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { pickOnlyOrderParcels, quoteAndAccept } from "./quote";

// E5 / T7 (unit 08): with no network the driver takes 10 parcels and the warehouse scans them and confirms the
// handover; back online, everything replays in the order it was done, once.
test.skip(({ browserName }) => browserName !== "chromium", "offline flow: Chromium only (Android Chrome is the offline target)");

const QUEUE_KEY = "c_offline_scan_queue_v1";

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

const queued = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]") as { kind: string; code?: string; conflict?: boolean }[], QUEUE_KEY);
const waiting = async (page: Page) => (await queued(page)).filter((x) => !x.conflict).length;

test("E5: 10 parcels taken and received offline replay in order with no duplicates", async ({ browser, page: customer }) => {
  test.setTimeout(240_000);
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912345608");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();

  await openLink(customer, new URL(link).pathname, "0912345608");
  const code = (await customer.getByTestId("order-code").textContent())!.trim();
  await declareOrder(customer, { parcels: "10", weight: "20", items: [["Sách", "10"]], receiverPhone: "0909123408", province: "Đà Nẵng" });
  await expect(customer.getByTestId("customer-status")).toContainText("Khách đã khai");
  const pin = await quoteAndAccept(ql, customer, code);
  const parcels = Array.from({ length: 10 }, (_, i) => `${code}-P${i + 1}`);

  // Driver: page open, network gone, takes all 10 parcels. The pickup is kept on the phone.
  const tx = await as(browser, "tx01@demo.test");
  await open(tx, `/ops/pickup/${code}`);
  await tx.context().setOffline(true);
  await tx.getByLabel("Mã nhận hàng (6 số trên điện thoại khách)").fill(pin);
  for (const p of parcels) await scan(tx, "Quét tem kiện", p);
  await tx.getByRole("button", { name: "Xác nhận đã nhận đủ 10 kiện" }).click();
  await expect(tx.getByText("Mất mạng — thao tác đã lưu trên máy, sẽ gửi khi có mạng.").first()).toBeVisible();
  await expect(tx.getByTestId("offline-sync-text")).toContainText("1 thao tác chờ gửi");
  await tx.context().setOffline(false);
  await expect.poll(async () => (await queued(tx)).length, { timeout: 30_000 }).toBe(0);
  // The pickup went in once: the order is no longer waiting for a pickup.
  await open(tx, "/ops");
  await expect(tx.getByTestId("pickup-queue").getByRole("link", { name: code })).toHaveCount(0);

  await open(tx, "/ops/handovers/new");
  await pickOnlyOrderParcels(tx, code);
  await tx.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
  await tx.waitForURL(/\/ops\/handovers\/\d+$/);
  const hoId = tx.url().split("/").pop()!;

  // Warehouse: network gone, scans 10 parcels (one twice) and a label of another order, and confirms.
  const kho = await as(browser, "kho01@demo.test");
  await open(kho, `/ops/handovers/${hoId}`);
  await kho.context().setOffline(true);
  for (const p of parcels) await scan(kho, "Mã cần nhận", p);
  await scan(kho, "Mã cần nhận", parcels[0]);
  const stranger = `${code}-P99`;
  await scan(kho, "Mã cần nhận", stranger);
  await expect(kho.getByTestId("offline-sync-text")).toContainText("11 thao tác chờ gửi");
  await kho.getByRole("button", { name: "Xác nhận bàn giao" }).click();
  await expect(kho.getByTestId("offline-sync-text")).toContainText("12 thao tác chờ gửi");
  const q = await queued(kho);
  expect(q.map((x) => x.kind === "handover_receive" ? x.code : x.kind)).toEqual([...parcels, stranger, "handover_confirm"]);

  // Back online: replayed in order (the confirm would be refused if it went before the scans), applied once.
  await kho.context().setOffline(false);
  await expect.poll(() => waiting(kho), { timeout: 30_000 }).toBe(0);
  // The refused scan is kept under "Cần xử lý" with the reason, not dropped.
  await expect(kho.getByTestId("offline-conflicts")).toContainText(`Nhận ${stranger}`);
  await expect(kho.getByTestId("offline-conflicts")).toContainText("Mã không thuộc bàn giao này.");
  await open(kho, `/ops/handovers/${hoId}`);
  await expect(kho.getByTestId("handover-status")).toContainText("Đã xác nhận");
  await expect(kho.getByText("Danh sách (10/10 đã nhận)")).toBeVisible();
  await expect(kho.getByTestId("offline-conflicts")).toContainText(`Nhận ${stranger}`); // survives the reload
  await kho.getByRole("button", { name: "Bỏ qua" }).click();
  await expect(kho.getByTestId("offline-conflicts")).toHaveCount(0);
});
