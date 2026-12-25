import { vnToday } from "../../src/lib/format";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { inspectPhoto, quoteAndAccept, pickOnlyOrderParcels } from "./quote";

// Multi-agency consolidation through the real screens, each role in its own browser:
// manager creates the order → customer declares on the link → driver picks up with the customer's QR →
// two-sided handover to the agency → blind check with a mismatch → hard block → manager unblocks →
// box (several orders possible), measure, seal with photo → owner creates a trip → loading handover →
// partner receives with arrival seal photo, sees no sender/agency → delivers with COD → COD hops.
// Chromium only (desktop + Android): the flow is long and drives seven browsers.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "long multi-role flow: Chromium + iPhone Safari");

const photo = (name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(`fake-jpeg-${name}-${Math.random()}`) });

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

test("consolidation: link → pickup → check/block → box/seal → trip → partner → COD", async ({ browser, page: customer }) => {
  // Safari on iPhone is emulated by Playwright's Windows WebKit, several times slower than a phone with these
  // many browsers open at once: give it room so a time-out is not mistaken for a broken step.
  test.setTimeout(test.info().project.name.includes("safari") ? 3 * 300_000 : 300_000);

  // ---------- manager 01 creates the order and gets the customer link ----------
  const ql = await as(browser, "ql01@demo.test");
  await expect(ql).toHaveURL(/\/ops$/);
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912345678");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();
  expect(link).toMatch(/\/k\//);

  // ---------- customer declares on the link (no account) ----------
  await openLink(customer, new URL(link).pathname, "0912345678");
  const code = (await customer.getByTestId("order-code").textContent())!.trim();
  await declareOrder(customer, { parcels: "2", weight: "6", items: [["Áo khoác", "2"], ["Giày", "1"]], cod: "500000" });
  await expect(customer.getByTestId("customer-status")).toContainText("Khách đã khai");
  const pin = await quoteAndAccept(ql, customer, code);
  const parcels = (await customer.getByTestId("customer-parcels").locator("li").allTextContents()).map((s) => s.trim());
  expect(parcels).toEqual([`${code}-P1`, `${code}-P2`]);

  // ---------- driver 01 scans the customer's QR and both parcel labels ----------
  const tx = await as(browser, "tx01@demo.test");
  await open(tx, "/ops/scan");
  await scan(tx, "Mã cần quét", `PK:${code}:${pin}`);
  await tx.waitForURL(new RegExp(`/ops/pickup/${code}`));
  for (const p of parcels) await scan(tx, "Quét tem kiện", p);
  await tx.getByRole("button", { name: "Xác nhận đã nhận đủ 2 kiện" }).click();
  await tx.waitForURL(/\/ops$/);

  // ---------- driver → agency: two-sided handover ----------
  await open(tx, "/ops/handovers/new");
  await pickOnlyOrderParcels(tx, code);
  await tx.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
  await tx.waitForURL(/\/ops\/handovers\/\d+$/);
  const hoId = tx.url().split("/").pop()!;
  await expect(tx.getByTestId("handover-status")).toContainText("Đang chờ xác nhận");

  const kho = await as(browser, "kho01@demo.test");
  await open(kho, `/ops/handovers/${hoId}`);
  for (const p of parcels) {
    await scan(kho, "Mã cần nhận", p);
    await expect(kho.getByText(`Đã nhận ${p}`)).toBeVisible();
  }
  await kho.getByRole("button", { name: "Xác nhận bàn giao" }).click();
  await expect(kho.getByTestId("handover-status")).toContainText("Đã xác nhận");

  // ---------- blind check with a mismatch → hard block ----------
  await open(kho, `/ops/orders/${code}`);
  await kho.getByRole("button", { name: "Bắt đầu kiểm" }).click();
  await expect(kho.getByText(/Đang kiểm mù/)).toBeVisible();
  await kho.getByLabel("Số kiện đếm được").fill("2");
  await kho.getByLabel("Số món đếm được").fill("2");
  await kho.getByLabel("Cân thực (kg)").fill("6");
  await inspectPhoto(kho);
  await kho.getByRole("button", { name: "Lưu kết quả kiểm" }).click();
  await expect(kho.getByTestId("order-status")).toContainText("Bị chặn");
  await expect(kho.getByText(/Đơn bị chặn: không chuyển bước được/)).toBeVisible();

  // Customer can no longer edit.
  await customer.reload();
  await expect(customer.getByText("Thông tin đã khóa")).toBeVisible();

  // ---------- manager is notified and unblocks with a reason ----------
  await open(ql, "/ops");
  await expect(ql.getByTestId("notifications")).toContainText(`Đơn ${code} bị chặn`);
  await open(ql, `/ops/orders/${code}`);
  await ql.getByLabel("Lý do (bắt buộc)").first().fill("Khách xác nhận chỉ gửi 2 món");
  await ql.getByRole("button", { name: "Gỡ chặn" }).click();
  await expect(ql.getByTestId("order-status")).toContainText("Đã kiểm");
  await expect(ql.getByTestId("history")).toContainText("Quản lý gỡ chặn");

  // ---------- box: add order, measure, seal with photo ----------
  await open(kho, "/ops/boxes");
  await kho.getByRole("button", { name: "Tạo thùng mới" }).click();
  await kho.waitForURL(/\/ops\/boxes\/01-[2-9A-HJ-NP-Z]{8}$/);
  const boxCode = (await kho.getByTestId("box-code").textContent())!.trim();
  const ext = (await kho.getByTestId("box-ext").textContent())!.trim();
  await kho.getByLabel("Số kiện bỏ vào").fill("2");
  await scan(kho, "Mã đơn hoặc tem kiện", code);
  await expect(kho.getByTestId("box-items")).toContainText(code);
  await kho.getByLabel("Cân (kg)").fill("7");
  await kho.getByLabel("Dài (cm)").fill("50");
  await kho.getByLabel("Rộng (cm)").fill("40");
  await kho.getByLabel("Cao (cm)").fill("30");
  await kho.getByRole("button", { name: "Lưu cân đo" }).click();
  await expect(kho.getByText("Đã lưu cân đo.")).toBeVisible();
  await kho.getByLabel("Số niêm phong (seal)").fill("SEAL-77");
  await kho.getByTestId("seal-photo").setInputFiles(photo("seal.jpg"));
  await expect(kho.getByText("Đã tải ảnh")).toBeVisible();
  await kho.getByRole("button", { name: "Niêm phong thùng" }).click();
  await expect(kho.getByTestId("box-status")).toContainText("Đã niêm phong");

  // ---------- owner creates a trip ----------
  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/trips");
  await owner.getByLabel("Tài xế xe gom").selectOption({ label: "Tài xế xe gom" });
  await owner.getByLabel("Đơn vị trung chuyển").selectOption({ label: "Đối tác trung chuyển" });
  await owner.getByRole("button", { name: "Tạo chuyến" }).click();
  await owner.waitForURL(/\/ops\/trips\/TR-/);
  const trip = owner.url().split("/").pop()!;

  // ---------- agency → trip driver (two-sided) ----------
  await open(kho, "/ops/handovers/new");
  await kho.getByLabel("Chuyến gom").selectOption(trip);
  await kho.getByLabel(new RegExp(boxCode)).check();
  await kho.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
  await kho.waitForURL(/\/ops\/handovers\/\d+$/);
  const loadId = kho.url().split("/").pop()!;
  const xe = await as(browser, "xegom@demo.test");
  await open(xe, `/ops/handovers/${loadId}`);
  await scan(xe, "Mã cần nhận", ext);
  await expect(xe.getByText(`Đã nhận ${ext}`)).toBeVisible();
  await xe.getByRole("button", { name: "Xác nhận bàn giao" }).click();
  await expect(xe.getByTestId("handover-status")).toContainText("Đã xác nhận");
  await open(xe, `/ops/trips/${trip}`);
  await expect(xe.getByTestId("trip-groups")).toContainText("1 thùng / 1 đơn / 2 kiện");

  // ---------- trip driver → transfer partner ----------
  await open(xe, "/ops/handovers/new");
  await xe.getByLabel("Loại bàn giao").selectOption("trip_partner");
  await xe.getByLabel("Chuyến gom").selectOption(trip);
  await xe.getByRole("button", { name: "Tạo phiếu bàn giao (1 mục)" }).click();
  await xe.waitForURL(/\/ops\/handovers\/\d+$/);

  const dt = await as(browser, "doitac@demo.test");
  await expect(dt).toHaveURL(/\/partner$/);
  await open(dt, `/partner/trips/${trip}`);
  await scan(dt, "Mã cần nhận", ext);
  await dt.getByLabel("Số niêm phong trên thùng").fill("SEAL-77");
  await dt.getByTestId("arrival-photo").setInputFiles(photo("arrival.jpg"));
  await expect(dt.getByText("Đã tải ảnh")).toBeVisible();
  await dt.getByRole("button", { name: "Nhận thùng này" }).click();
  await expect(dt.getByText(`Đã nhận thùng ${ext}`)).toBeVisible();
  await dt.getByRole("button", { name: "Xác nhận bàn giao" }).click();
  await expect(dt.getByTestId("partner-shipments")).toContainText("Trần Thị Nhận");

  // Blind shipping: the partner page never shows the sender, the agency or the internal box code.
  const html = await dt.content();
  for (const secret of ["Nguyễn Văn Gửi", "0912345678", "Phố Huế", "Đại lý 01", boxCode]) expect(html).not.toContain(secret);
  await open(dt, `/ops/orders/${code}`);
  await expect(dt).toHaveURL(/\/partner$/); // partner cannot enter the internal area

  // ---------- partner delivers and collects COD ----------
  await open(dt, `/partner/trips/${trip}`);
  const item = dt.getByTestId("partner-shipments").locator("li", { hasText: code });
  await item.getByRole("button", { name: "Đã giao người nhận" }).click();
  // Wait for the server to record it: the button text itself contains "Đã giao", so check that the button
  // is gone and the status badge changed (against a remote deployment the reply takes a moment).
  await expect(item.getByRole("button", { name: "Đã giao người nhận" })).toHaveCount(0);
  await expect(item.locator(".badge")).toHaveText("Đã giao");

  // ---------- COD hops: partner → owner → agency → customer ----------
  await open(owner, "/ops/ledger");
  // Unit 06: plain names, no "Sổ 1/2/3".
  for (const t of [/^Công nợ đại lý/, /^Thu hộ: tiền thu hộ/]) await expect(owner.getByRole("heading", { name: t })).toBeVisible();
  await expect(owner.getByText(/Sổ [123]/)).toHaveCount(0);
  const codCard = owner.locator(".card", { hasText: "Thu hộ: ghi chuyển tiền" });
  await codCard.getByLabel("Đơn").selectOption(code);
  await codCard.getByLabel("Chặng").selectOption("remitted_to_owner");
  await codCard.getByLabel("Số tiền (VND)").fill("500000");
  await codCard.getByRole("button", { name: "Ghi chuyển" }).click();
  await expect(owner.getByText("Đã ghi chuyển thu hộ.")).toBeVisible();
  await codCard.getByLabel("Đơn").selectOption(code);
  await codCard.getByLabel("Chặng").selectOption("paid_to_agency");
  await codCard.getByLabel("Số tiền (VND)").fill("500000");
  await codCard.getByRole("button", { name: "Ghi chuyển" }).click();
  await expect(owner.getByText("Đã ghi chuyển thu hộ.")).toBeVisible();

  await open(ql, `/ops/orders/${code}`);
  await ql.getByRole("tab", { name: "Tiền" }).click();
  await ql.getByLabel("Số tiền trả khách (VND)").fill("500000");
  await ql.getByRole("button", { name: "Ghi đã trả khách" }).click();
  await expect(ql.getByText("Đã ghi trả thu hộ cho khách.")).toBeVisible();
  await expect(ql.getByTestId("order-status")).toContainText("Đã giao người nhận");

  // ---------- CSV report ----------
  const today = vnToday();
  const csv = await owner.request.get(`/api/c-report?from=${today}&to=${today}`);
  expect(csv.ok()).toBe(true);
  expect(await csv.text()).toContain("Đại lý 01 (demo)");

  for (const p of [ql, tx, kho, owner, xe, dt]) await p.context().close();
});

test("consolidation: agency 02 cannot open or scan agency 01's order", async ({ browser }) => {
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912345678");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  await expect(ql.getByText(/Đã tạo đơn/)).toBeVisible();
  const code = (await ql.getByText(/Đã tạo đơn/).textContent())!.match(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]/)![0];

  const ql2 = await as(browser, "ql02@demo.test");
  await open(ql2, `/ops/orders/${code}`);
  await expect(ql2.getByText(/Không tìm thấy đơn/)).toBeVisible();
  await open(ql2, "/ops/scan");
  await scan(ql2, "Mã cần quét", code);
  await expect(ql2.getByText(/không thuộc đại lý của bạn/)).toBeVisible();
  await open(ql2, "/ops/orders");
  await expect(ql2.getByText(code)).toHaveCount(0);
  for (const p of [ql, ql2]) await p.context().close();
});
