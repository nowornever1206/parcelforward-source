import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { filterOrders, login, open, openLink, openNewOrder } from "./helpers";
import { inspectPhoto, quoteAndAccept, pickOnlyOrderParcels } from "./quote";

// Requirement map (plan 08 §3), remaining "Cấu trúc 3 tầng" / "Quyền xem" rows:
//  - Nhiều điểm thu hàng: orders created at 2 pickup points (manager desk + warehouse staff) of one agency.
//  - Gộp chung để gom hàng: boxes of agency 01 and 02 loaded onto the same trip.
//  - Quản lý: thấy mọi đơn của đại lý.
// Every run creates its own orders/boxes/trip, so the 4 device profiles can share one DB.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "requirement map: Chromium + iPhone Safari");

const photo = (name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(`fake-jpeg-${name}-${Math.random()}`) });
const phone = () => `091${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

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

// Creates an order from `creator`'s screen; returns the code and the customer link path.
async function newOrder(browser: Browser, creator: Page, tel: string): Promise<{ code: string; path: string }> {
  await open(creator, "/ops/orders");
  await openNewOrder(creator);
  await creator.getByLabel("SĐT người gửi").fill(tel);
  await creator.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const path = new URL((await creator.getByTestId("customer-link").textContent())!.trim()).pathname;
  const ctx = await browser.newContext({ ...test.info().project.use });
  const customer = await ctx.newPage();
  await open(customer, path);
  const code = (await customer.getByTestId("order-code").textContent())!.trim();
  await ctx.close();
  return { code, path };
}

// One agency, start to finish: order → declare (1 parcel) → driver pickup → handover → check → box → seal.
async function sealedBox(browser: Browser, ag: "01" | "02"): Promise<{ order: string; box: string; ext: string; kho: Page }> {
  const ql = await as(browser, `ql${ag}@demo.test`);
  const tel = phone();
  const { code, path } = await newOrder(browser, ql, tel);

  const ctx = await browser.newContext({ ...test.info().project.use });
  const c = await ctx.newPage();
  await openLink(c, path, tel);
  await declareOrder(c, { items: [["Sách", "1"]], senderName: "Người Gửi Thử", senderStreet: "1 Phố Thử", receiverName: "Người Nhận Thử", receiverPhone: "0909000111", street: "2 Đường Thử" });
  await expect(c.getByTestId("customer-status")).toContainText("Khách đã khai");
  const pin = await quoteAndAccept(ql, c, code);
  const parcel = (await c.getByTestId("customer-parcels").locator("li").first().textContent())!.trim();
  await ctx.close();

  const tx = await as(browser, `tx${ag}@demo.test`);
  await open(tx, "/ops/scan");
  await scan(tx, "Mã cần quét", `PK:${code}:${pin}`);
  await tx.waitForURL(new RegExp(`/ops/pickup/${code}`));
  await scan(tx, "Quét tem kiện", parcel);
  await tx.getByRole("button", { name: "Xác nhận đã nhận đủ 1 kiện" }).click();
  await tx.waitForURL(/\/ops$/);
  await open(tx, "/ops/handovers/new");
  await pickOnlyOrderParcels(tx, code);
  await tx.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
  await tx.waitForURL(/\/ops\/handovers\/\d+$/);
  const hoId = tx.url().split("/").pop()!;

  const kho = await as(browser, `kho${ag}@demo.test`);
  await open(kho, `/ops/handovers/${hoId}`);
  await scan(kho, "Mã cần nhận", parcel);
  await expect(kho.getByText(`Đã nhận ${parcel}`)).toBeVisible();
  await kho.getByRole("button", { name: "Xác nhận bàn giao" }).click();
  await expect(kho.getByTestId("handover-status")).toContainText("Đã xác nhận");

  await open(kho, `/ops/orders/${code}`);
  await kho.getByRole("button", { name: "Bắt đầu kiểm" }).click();
  await kho.getByLabel("Số kiện đếm được").fill("1");
  await kho.getByLabel("Số món đếm được").fill("1");
  await kho.getByLabel("Cân thực (kg)").fill("3");
  await inspectPhoto(kho);
  await kho.getByRole("button", { name: "Lưu kết quả kiểm" }).click();
  await expect(kho.getByTestId("order-status")).toContainText("Đã kiểm");

  await open(kho, "/ops/boxes");
  await kho.getByRole("button", { name: "Tạo thùng mới" }).click();
  await kho.waitForURL(new RegExp(`/ops/boxes/${ag}-[2-9A-HJ-NP-Z]{8}$`));
  const box = (await kho.getByTestId("box-code").textContent())!.trim();
  const ext = (await kho.getByTestId("box-ext").textContent())!.trim();
  await kho.getByLabel("Số kiện bỏ vào").fill("1");
  await scan(kho, "Mã đơn hoặc tem kiện", code);
  await expect(kho.getByTestId("box-items")).toContainText(code);
  await kho.getByLabel("Cân (kg)").fill("3");
  await kho.getByLabel("Dài (cm)").fill("30");
  await kho.getByLabel("Rộng (cm)").fill("20");
  await kho.getByLabel("Cao (cm)").fill("20");
  await kho.getByRole("button", { name: "Lưu cân đo" }).click();
  await expect(kho.getByText("Đã lưu cân đo.")).toBeVisible();
  await kho.getByLabel("Số niêm phong (seal)").fill(`SEAL-${ag}-${Date.now() % 100000}`);
  await kho.getByTestId("seal-photo").setInputFiles(photo("seal.jpg"));
  await expect(kho.getByText("Đã tải ảnh")).toBeVisible();
  await kho.getByRole("button", { name: "Niêm phong thùng" }).click();
  await expect(kho.getByTestId("box-status")).toContainText("Đã niêm phong");
  return { order: code, box, ext, kho };
}

test("Nhiều điểm thu hàng: đơn tạo ở 2 điểm (quầy quản lý, kho) cùng thuộc đại lý 01", async ({ browser }) => {
  const ql01 = await as(browser, "ql01@demo.test");
  const kho01 = await as(browser, "kho01@demo.test");
  const a = await newOrder(browser, ql01, phone());
  const b = await newOrder(browser, kho01, phone());

  const owner = await as(browser, "owner@demo.test");
  for (const code of [a.code, b.code]) {
    await filterOrders(owner, code);
    await expect(owner.locator("tr, .c-order-card", { hasText: code }).filter({ visible: true })).toContainText("ĐL 01");
  }
  // Agency 02 sees neither.
  const ql02 = await as(browser, "ql02@demo.test");
  for (const code of [a.code, b.code]) {
    await filterOrders(ql02, code);
    await expect(ql02.locator("tr, .c-order-card", { hasText: code }).filter({ visible: true })).toHaveCount(0);
  }
});

test("Quản lý thấy mọi đơn của đại lý (cả đơn nhân viên kho tạo)", async ({ browser }) => {
  const kho01 = await as(browser, "kho01@demo.test");
  const ql01 = await as(browser, "ql01@demo.test");
  const byStaff = await newOrder(browser, kho01, phone());
  const byManager = await newOrder(browser, ql01, phone());

  await open(ql01, "/ops/orders");
  for (const code of [byStaff.code, byManager.code]) await expect(ql01.locator("tr, .c-order-card", { hasText: code }).filter({ visible: true })).toBeVisible();
  await open(ql01, `/ops/orders/${byStaff.code}`);
  await expect(ql01.getByTestId("order-status")).toBeVisible();
  await expect(ql01.getByText("Không tìm thấy đơn, hoặc đơn không thuộc đại lý của bạn.")).toHaveCount(0);
});

test("Gộp chung: thùng của đại lý 01 và 02 lên cùng một chuyến", async ({ browser }) => {
  // Safari on iPhone is emulated by Playwright's Windows WebKit, several times slower than a phone with these
  // many browsers open at once: give it room so a time-out is not mistaken for a broken step.
  test.setTimeout(test.info().project.name.includes("safari") ? 3 * 360_000 : 360_000);
  const one = await sealedBox(browser, "01");
  const two = await sealedBox(browser, "02");

  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/trips");
  await owner.getByLabel("Tài xế xe gom").selectOption({ label: "Tài xế xe gom" });
  await owner.getByLabel("Đơn vị trung chuyển").selectOption({ label: "Đối tác trung chuyển" });
  await owner.getByRole("button", { name: "Tạo chuyến" }).click();
  await owner.waitForURL(/\/ops\/trips\/TR-/);
  const trip = owner.url().split("/").pop()!;

  const xe = await as(browser, "xegom@demo.test");
  for (const s of [one, two]) {
    await open(s.kho, "/ops/handovers/new");
    await s.kho.getByLabel("Chuyến gom").selectOption(trip);
    await s.kho.getByLabel(new RegExp(s.box)).check();
    await s.kho.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
    await s.kho.waitForURL(/\/ops\/handovers\/\d+$/);
    const id = s.kho.url().split("/").pop()!;
    await open(xe, `/ops/handovers/${id}`);
    await scan(xe, "Mã cần nhận", s.ext);
    await expect(xe.getByText(`Đã nhận ${s.ext}`)).toBeVisible();
    await xe.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await expect(xe.getByTestId("handover-status")).toContainText("Đã xác nhận");
  }

  await open(owner, `/ops/trips/${trip}`);
  const groups = owner.getByTestId("trip-groups");
  await expect(groups).toContainText("Đại lý 01");
  await expect(groups).toContainText("Đại lý 02");
  await expect(groups.locator("li")).toHaveCount(2);
  for (const li of await groups.locator("li").all()) await expect(li).toContainText("1 thùng / 1 đơn / 1 kiện");
});
