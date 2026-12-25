import { test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { inspectPhoto, quoteAndAccept, pickOnlyOrderParcels } from "./quote";
import { answerStepUp, stepUp } from "./totp";
import { caption, enter, pause } from "./tour";

// Demo tour, not a regression test: the cases beyond the happy path, filmed as short videos per role action.
// Set-up work (making the order, receiving it, boxing it) runs quietly; only the case itself is filmed.
//   TOUR=1 npx playwright test -c playwright.video.config.ts tests/e2e/zz-cases-tour.spec.ts
test.skip(!process.env.TOUR, "demo tour: set TOUR=1");
test.setTimeout(900_000);

const OUT = join(process.cwd(), ".data", "video-r8");
const photo = (name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(`fake-jpeg-${name}-${Math.random()}`) });
type State = Awaited<ReturnType<BrowserContext["storageState"]>>;

async function scan(page: Page, label: string, code: string) {
  const box = page.getByLabel(label);
  await box.fill(code);
  await box.press("Enter");
}

// ---- quiet (not filmed) sessions: one sign-in per account, reused ----
const states = new Map<string, State>();
async function stateOf(browser: Browser, email: string): Promise<State> {
  if (!states.has(email)) {
    const ctx = await browser.newContext({ ...test.info().project.use, recordVideo: undefined });
    const p = await ctx.newPage();
    await login(p, { email, password: DEMO_PASSWORD });
    states.set(email, await ctx.storageState());
    await ctx.close();
  }
  return states.get(email)!;
}
async function quiet<T>(browser: Browser, email: string | null, fn: (p: Page) => Promise<T>): Promise<T> {
  const ctx = await browser.newContext({
    ...test.info().project.use, recordVideo: undefined, ...(email ? { storageState: await stateOf(browser, email) } : {}),
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(30_000);
  if (email) answerStepUp(p, email);
  try { return await fn(p); } finally { await ctx.close(); }
}

// ---- one filmed take, saved as OUT/name-<project>.webm ----
async function take(browser: Browser, name: string, steps: (p: Page) => Promise<void>, state?: State) {
  mkdirSync(OUT, { recursive: true });
  const ctx = await browser.newContext({ ...test.info().project.use, ...(state ? { storageState: state } : {}) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(30_000);
  const video = p.video()!;
  await steps(p);
  await ctx.close();
  await video.saveAs(join(OUT, `${name}-${test.info().project.name}.webm`));
}

type Order = { code: string; link: string; pin: string; parcels: string[]; customer: State };

// Manager makes the order, the customer declares 2 parcels (cod, items), the customer accepts the quote.
async function makeOrder(browser: Browser, o: { phone: string; cod: string; items: [string, string][]; accept?: boolean }): Promise<Order> {
  return quiet(browser, "ql01@demo.test", async (ql) => {
    await open(ql, "/ops/orders");
    await openNewOrder(ql);
    await ql.getByLabel("SĐT người gửi").fill(o.phone);
    await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
    const link = (await ql.getByTestId("customer-link").textContent())!.trim();
    const cctx = await browser.newContext({ ...test.info().project.use, recordVideo: undefined });
    const c = await cctx.newPage();
    c.setDefaultTimeout(30_000);
    await openLink(c, new URL(link).pathname, o.phone);
    const code = (await c.getByTestId("order-code").textContent())!.trim();
    await declareOrder(c, { parcels: "2", weight: "6", items: o.items, cod: o.cod });
    await c.getByTestId("customer-status").getByText("Khách đã khai").waitFor();
    const pin = o.accept === false ? "" : await quoteAndAccept(ql, c, code);
    const parcels = o.accept === false ? [] : (await c.getByTestId("customer-parcels").locator("li").allTextContents()).map((s) => s.trim());
    const customer = await cctx.storageState();
    await cctx.close();
    return { code, link, pin, parcels, customer };
  });
}

// Driver 01 picks up with the customer's QR, hands to the agency; the warehouse confirms.
async function receive(browser: Browser, o: Order) {
  const hoId = await quiet(browser, "tx01@demo.test", async (tx) => {
    await open(tx, "/ops/scan");
    await scan(tx, "Mã cần quét", `PK:${o.code}:${o.pin}`);
    await tx.waitForURL(new RegExp(`/ops/pickup/${o.code}`));
    for (const p of o.parcels) await scan(tx, "Quét tem kiện", p);
    await tx.getByRole("button", { name: "Xác nhận đã nhận đủ 2 kiện" }).click();
    await tx.waitForURL(/\/ops$/);
    await open(tx, "/ops/handovers/new");
    await pickOnlyOrderParcels(tx, o.code);
    await tx.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
    await tx.waitForURL(/\/ops\/handovers\/\d+$/);
    return tx.url().split("/").pop()!;
  });
  await quiet(browser, null, async (kho) => {
    await login(kho, { email: "kho01@demo.test", password: DEMO_PASSWORD });
    await open(kho, `/ops/handovers/${hoId}`);
    for (const p of o.parcels) {
      await scan(kho, "Mã cần nhận", p);
      await kho.getByText(`Đã nhận ${p}`).waitFor();
    }
    await kho.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await kho.getByTestId("handover-status").getByText(/Đã xác nhận/).waitFor();
  });
}

async function khoCheck(kho: Page, code: string, items: string) {
  await open(kho, `/ops/orders/${code}`);
  await kho.getByRole("button", { name: "Bắt đầu kiểm" }).click();
  await kho.getByText(/Đang kiểm mù/).waitFor();
  await kho.getByLabel("Số kiện đếm được").fill("2");
  await kho.getByLabel("Số món đếm được").fill(items);
  await kho.getByLabel("Cân thực (kg)").fill("6");
  await inspectPhoto(kho);
}

// ================= 1. Domestic order with cash on delivery =================
test("tour 1: đơn trong nước có thu hộ", async ({ browser }) => {
  const o = await makeOrder(browser, { phone: "0912111001", cod: "500000", items: [["Áo khoác", "2"]] });
  await receive(browser, o);
  let trip = "";
  let boxCode = "";
  let ext = "";
  await quiet(browser, null, async (kho) => {
    await login(kho, { email: "kho01@demo.test", password: DEMO_PASSWORD });
    await khoCheck(kho, o.code, "2");
    await kho.getByRole("button", { name: "Lưu kết quả kiểm" }).click();
    await kho.getByTestId("order-status").getByText(/Đã kiểm/).waitFor();
    await open(kho, "/ops/boxes");
    await kho.getByRole("button", { name: "Tạo thùng mới" }).click();
    await kho.waitForURL(/\/ops\/boxes\/01-[2-9A-HJ-NP-Z]{8}$/);
    boxCode = (await kho.getByTestId("box-code").textContent())!.trim();
    ext = (await kho.getByTestId("box-ext").textContent())!.trim();
    await kho.getByLabel("Số kiện bỏ vào").fill("2");
    await scan(kho, "Mã đơn hoặc tem kiện", o.code);
    await kho.getByTestId("box-items").getByText(o.code).waitFor();
    await kho.getByLabel("Cân (kg)").fill("7");
    await kho.getByLabel("Dài (cm)").fill("50");
    await kho.getByLabel("Rộng (cm)").fill("40");
    await kho.getByLabel("Cao (cm)").fill("30");
    await kho.getByRole("button", { name: "Lưu cân đo" }).click();
    await kho.getByText("Đã lưu cân đo.").waitFor();
    await kho.getByLabel("Số niêm phong (seal)").fill("SEAL-COD");
    await kho.getByTestId("seal-photo").setInputFiles(photo("seal.jpg"));
    await kho.getByText("Đã tải ảnh").waitFor();
    await kho.getByRole("button", { name: "Niêm phong thùng" }).click();
    await kho.getByTestId("box-status").getByText(/Đã niêm phong/).waitFor();
  });
  await quiet(browser, "owner@demo.test", async (ow) => {
    await open(ow, "/ops/trips");
    await ow.getByLabel("Tài xế xe gom").selectOption({ label: "Tài xế xe gom" });
    await ow.getByLabel("Đơn vị trung chuyển").selectOption({ label: "Đối tác trung chuyển" });
    await ow.getByRole("button", { name: "Tạo chuyến" }).click();
    await ow.waitForURL(/\/ops\/trips\/TR-/);
    trip = ow.url().split("/").pop()!;
  });
  const loadId = await quiet(browser, null, async (kho) => {
    await login(kho, { email: "kho01@demo.test", password: DEMO_PASSWORD });
    await open(kho, "/ops/handovers/new");
    await kho.getByLabel("Chuyến gom").selectOption(trip);
    await kho.getByLabel(new RegExp(boxCode)).check();
    await kho.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
    await kho.waitForURL(/\/ops\/handovers\/\d+$/);
    return kho.url().split("/").pop()!;
  });
  await quiet(browser, null, async (xe) => {
    await login(xe, { email: "xegom@demo.test", password: DEMO_PASSWORD });
    await open(xe, `/ops/handovers/${loadId}`);
    await scan(xe, "Mã cần nhận", ext);
    await xe.getByText(`Đã nhận ${ext}`).waitFor();
    await xe.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await xe.getByTestId("handover-status").getByText(/Đã xác nhận/).waitFor();
    await open(xe, "/ops/handovers/new");
    await xe.getByLabel("Loại bàn giao").selectOption("trip_partner");
    await xe.getByLabel("Chuyến gom").selectOption(trip);
    await xe.getByRole("button", { name: "Tạo phiếu bàn giao (1 mục)" }).click();
    await xe.waitForURL(/\/ops\/handovers\/\d+$/);
  });

  await take(browser, "A1-doi-tac-nhan-va-giao-thu-ho", async (dt) => {
    await open(dt, `/partner/trips/${trip}`);
    await caption(dt, null, "Đối tác chỉ thấy mã thùng của chuyến mình. Không thấy người gửi, đại lý gốc.");
    await pause(dt, 3500);
    await scan(dt, "Mã cần nhận", ext);
    await dt.getByLabel("Số niêm phong trên thùng").fill("SEAL-COD");
    await dt.getByTestId("arrival-photo").setInputFiles(photo("arrival.jpg"));
    await dt.getByText("Đã tải ảnh").waitFor();
    await caption(dt, null, "Nhận thùng: nhập số niêm phong, chụp ảnh còn nguyên tem.");
    await pause(dt, 2500);
    await dt.getByRole("button", { name: "Nhận thùng này" }).click();
    await dt.getByText(`Đã nhận thùng ${ext}`).waitFor();
    await dt.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await dt.getByTestId("partner-shipments").getByText("Trần Thị Nhận").waitFor();
    await caption(dt, true, "Chỉ khi đang giao, đối tác mới thấy người nhận cuối.");
    await pause(dt, 3000);
    const item = dt.getByTestId("partner-shipments").locator("li", { hasText: o.code });
    await item.getByRole("button", { name: "Đã giao người nhận" }).click();
    await item.locator(".badge").getByText("Đã giao").waitFor();
    await caption(dt, true, "Giao xong. Đối tác đang giữ 500.000 đ thu hộ, phải chuyển lại cho chủ.");
    await pause(dt, 3500);
    await open(dt, `/ops/orders/${o.code}`);
    await caption(dt, false, "Thử vào khu nhân viên: bị đưa về trang đối tác.");
    await pause(dt, 3000);
  }, await stateOf(browser, "doitac@demo.test"));

  await take(browser, "A2-chu-ghi-chuyen-tien-thu-ho", async (ow) => {
    await open(ow, "/ops/ledger");
    await caption(ow, null, "Chủ: sổ công nợ đại lý và sổ thu hộ tách riêng.");
    await pause(ow, 3000);
    const card = ow.locator(".card", { hasText: "Thu hộ: ghi chuyển tiền" });
    await card.getByLabel("Đơn").selectOption(o.code);
    await card.getByLabel("Chặng").selectOption("remitted_to_owner");
    await card.getByLabel("Số tiền (VND)").fill("500000");
    await caption(ow, null, "Chặng 1: đối tác chuyển tiền thu hộ cho chủ.");
    await pause(ow, 2500);
    await card.getByRole("button", { name: "Ghi chuyển" }).click();
    await ow.getByText("Đã ghi chuyển thu hộ.").waitFor();
    await card.getByLabel("Đơn").selectOption(o.code);
    await card.getByLabel("Chặng").selectOption("paid_to_agency");
    await card.getByLabel("Số tiền (VND)").fill("500000");
    await caption(ow, null, "Chặng 2: chủ chuyển cho đại lý.");
    await pause(ow, 2500);
    await card.getByRole("button", { name: "Ghi chuyển" }).click();
    await ow.getByText("Đã ghi chuyển thu hộ.").waitFor();
    await caption(ow, true, "Mỗi chặng tiền đều có dòng ghi, không sửa xóa được.");
    await pause(ow, 3000);
  }, await stateOf(browser, "owner@demo.test"));

  await take(browser, "A3-quan-ly-tra-tien-cho-khach", async (ql) => {
    await open(ql, `/ops/orders/${o.code}`);
    await caption(ql, null, "Quản lý đại lý: ghi đã trả tiền thu hộ cho khách.");
    await pause(ql, 2500);
    await ql.getByRole("tab", { name: "Tiền" }).click();
    await ql.getByLabel("Số tiền trả khách (VND)").fill("500000");
    await ql.getByRole("button", { name: "Ghi đã trả khách" }).click();
    await ql.getByText("Đã ghi trả thu hộ cho khách.").waitFor();
    await caption(ql, true, "Xong vòng tiền: đối tác → chủ → đại lý → khách. Đơn thành Đã giao người nhận.");
    await pause(ql, 4000);
  }, await stateOf(browser, "ql01@demo.test"));
});

// ================= 2. Count mismatch → hard block → manager unblocks =================
test("tour 2: lệch số lượng", async ({ browser }) => {
  const o = await makeOrder(browser, { phone: "0912111002", cod: "0", items: [["Áo khoác", "2"], ["Giày", "1"]] });
  await receive(browser, o);
  await take(browser, "B1-kho-dem-lech-bi-chan", async (kho) => {
    await enter(kho, "kho01@demo.test", "Nhân viên kho 01");
    await khoCheck(kho, o.code, "2");
    await caption(kho, null, "Kho đếm 2 món, khách khai 3. Kho không thấy số khách khai trước khi lưu.");
    await pause(kho, 3000);
    await kho.getByRole("button", { name: "Lưu kết quả kiểm" }).click();
    await kho.getByTestId("order-status").getByText(/Bị chặn/).waitFor();
    await caption(kho, false, "Lệch số lượng: đơn bị chặn, không chuyển bước tiếp được.");
    await pause(kho, 4000);
  });
  await take(browser, "B2-quan-ly-go-chan", async (ql) => {
    await open(ql, "/ops");
    await ql.getByTestId("notifications").getByText(`Đơn ${o.code} bị chặn`).waitFor();
    await caption(ql, null, "Quản lý nhận thông báo ngay khi đơn bị chặn.");
    await pause(ql, 3000);
    await open(ql, `/ops/orders/${o.code}`);
    await ql.getByLabel("Lý do (bắt buộc)").first().fill("Khách xác nhận chỉ gửi 2 món");
    await caption(ql, null, "Chỉ quản lý mở chặn, bắt buộc ghi lý do.");
    await pause(ql, 2500);
    await ql.getByRole("button", { name: "Gỡ chặn" }).click();
    await ql.getByTestId("order-status").getByText(/Đã kiểm/).waitFor();
    await ql.getByTestId("history").getByText("Quản lý gỡ chặn").waitFor();
    await caption(ql, true, "Đã mở chặn. Nhật ký lưu ai mở, lúc nào, vì sao.");
    await pause(ql, 4000);
  }, await stateOf(browser, "ql01@demo.test"));
});

// ================= 3. Incident report with a photo =================
test("tour 3: báo sự cố", async ({ browser }) => {
  const o = await makeOrder(browser, { phone: "0912111003", cod: "0", items: [["Áo khoác", "2"]] });
  await receive(browser, o);
  await take(browser, "C1-kho-bao-su-co", async (kho) => {
    await enter(kho, "kho01@demo.test", "Nhân viên kho 01");
    await open(kho, `/ops/orders/${o.code}`);
    await caption(kho, null, "Màn hình nào cũng có Báo sự cố: hư hỏng, thiếu hàng, nhầm đơn.");
    await pause(kho, 3000);
    await kho.getByRole("tab", { name: "Báo sự cố" }).click();
    await kho.getByLabel("Loại", { exact: true }).selectOption({ label: "Hư hỏng" });
    await kho.getByLabel("Mô tả").fill("Kiện 1 móp góc, rách bao");
    await kho.getByTestId("incident-photo").setInputFiles(photo("hu-hong.jpg"));
    await kho.getByText("Đã tải ảnh").waitFor();
    await caption(kho, null, "Bắt buộc có ảnh thực tế và mô tả. Thiếu một trong hai thì nút bị khóa.");
    await pause(kho, 3000);
    await kho.getByRole("button", { name: "Gửi báo sự cố" }).click();
    await open(kho, "/ops/incidents");
    await kho.getByText("Kiện 1 móp góc, rách bao").first().waitFor();
    await caption(kho, true, "Sự cố gắn vào đơn và tài khoản đang giữ hàng lúc đó.");
    await pause(kho, 4000);
  });
  await take(browser, "C2-quan-ly-thay-su-co", async (ql) => {
    await open(ql, "/ops/incidents");
    await caption(ql, null, "Quản lý đại lý xem sự cố của đại lý mình và xử lý.");
    await pause(ql, 4000);
  }, await stateOf(browser, "ql01@demo.test"));
});

// ================= 4. Edit after declaring, then cancel =================
test("tour 4: sửa đơn và hủy đơn", async ({ browser }) => {
  const o = await makeOrder(browser, { phone: "0912111004", cod: "0", items: [["Áo khoác", "2"]] });
  await take(browser, "D1-quan-ly-sua-va-huy", async (ql) => {
    await open(ql, `/ops/orders/${o.code}`);
    await caption(ql, null, "Quản lý sửa đơn: mọi lần sửa ghi lại giá trị cũ, giá trị mới, lý do.");
    await pause(ql, 3000);
    await ql.getByRole("tab", { name: "Sửa" }).click();
    await ql.getByLabel("Trường").selectOption("receiver_name");
    await ql.getByLabel("Giá trị mới").fill("Trần Thị Nhận (đổi)");
    await ql.getByLabel("Lý do (bắt buộc)").last().fill("Khách báo đổi người nhận");
    await pause(ql, 2000);
    await ql.getByRole("button", { name: "Lưu thay đổi" }).click();
    await ql.getByText("Đã sửa, ghi nhật ký giá trị cũ → mới.").waitFor();
    await caption(ql, true, "Đã sửa và ghi nhật ký. Sau khi kho kiểm, chỉ quản lý sửa được.");
    await pause(ql, 3500);
    await ql.getByRole("tab", { name: "Hủy đơn" }).click();
    await ql.getByLabel("Lý do hủy (bắt buộc)").fill("Khách không gửi nữa");
    await caption(ql, null, "Hủy đơn cũng bắt buộc ghi lý do.");
    await pause(ql, 2500);
    await ql.getByRole("button", { name: /Hủy đơn/ }).click();
    await ql.getByTestId("order-status").getByText(/Đã hủy/).waitFor();
    await caption(ql, true, "Đơn đã hủy. Không xóa, vẫn còn trong lịch sử.");
    await pause(ql, 3500);
  }, await stateOf(browser, "ql01@demo.test"));
  await take(browser, "D2-khach-thay-don-da-huy", async (c) => {
    await open(c, new URL(o.link).pathname);
    await c.waitForURL(new RegExp(`/track/${o.code}`));
    await caption(c, null, "Khách mở link cũ: được đưa sang trang tra cứu, không còn ô khai.");
    await pause(c, 3000);
    await c.getByLabel(/Số điện thoại/).fill("0912111004");
    await c.getByRole("button", { name: "Xem đơn" }).click();
    await c.getByText("Đơn này đã bị hủy").waitFor();
    await caption(c, true, "Khách thấy rõ: đơn đã bị hủy.");
    await pause(c, 3500);
  }, o.customer);
});

// ================= 5. Transfer between agencies =================
test("tour 5: điều chuyển đại lý", async ({ browser }) => {
  await quiet(browser, "owner@demo.test", async (ow) => {
    await open(ow, "/ops/settings");
    const toggle = ow.getByLabel("Cho phép điều chuyển đơn sang đại lý khác");
    if (!(await toggle.isChecked())) {
      await toggle.check();
      await ow.getByRole("button", { name: "Lưu cài đặt" }).click();
      await ow.getByText("Đã lưu cài đặt. Áp dụng ngay.").waitFor({ timeout: 120_000 });
    }
  });
  const href = await quiet(browser, "ql01@demo.test", async (ql) => {
    await open(ql, "/ops/orders");
    await openNewOrder(ql);
    await ql.getByLabel("SĐT người gửi").fill("0912111005");
    await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
    return (await ql.getByRole("link", { name: "Mở đơn" }).getAttribute("href"))!;
  });
  const code = href.split("/").pop()!;
  await take(browser, "E1-dai-ly-01-dieu-chuyen", async (ql) => {
    await open(ql, href);
    await caption(ql, null, "Đại lý 01 quá tải: chuyển đơn sang đại lý 02. Chủ phải bật tính năng này trước.");
    await pause(ql, 3500);
    await ql.getByRole("tab", { name: "Điều chuyển" }).click();
    const target = ql.getByLabel("Đại lý nhận xử lý");
    await target.selectOption((await target.locator("option", { hasText: /^02 · / }).getAttribute("value"))!);
    await ql.getByLabel("Lý do điều chuyển (bắt buộc)").fill("Kho 01 quá tải");
    await pause(ql, 2000);
    await ql.getByRole("button", { name: "Điều chuyển đại lý" }).click();
    await ql.getByTestId("transferred-summary").waitFor();
    await caption(ql, true, "Đã chuyển. Đại lý 01 chỉ còn bản tóm tắt chỉ đọc, không thấy thông tin khách.");
    await pause(ql, 4000);
  }, await stateOf(browser, "ql01@demo.test"));
  await take(browser, "E2-dai-ly-02-nhan-don", async (ql2) => {
    await open(ql2, `/ops/orders/${code}`);
    await ql2.getByText("Đại lý gốc: ĐL 01 → Xử lý: ĐL 02").waitFor();
    await caption(ql2, true, "Đại lý 02 xử lý đơn. Vẫn ghi rõ đại lý gốc để tính hoa hồng, trách nhiệm.");
    await pause(ql2, 4500);
  }, await stateOf(browser, "ql02@demo.test"));
});

// ================= 6. Agency statement on screen and in Excel =================
test("tour 6: đối soát công nợ", async ({ browser }) => {
  const state = await quiet(browser, "ql01@demo.test", async (ql) => {
    await stepUp(ql, "ql01@demo.test"); // fresh two-step code, valid 5 minutes
    return ql.context().storageState();
  });
  await take(browser, "F1-bang-ke-cong-no", async (ql) => {
    await open(ql, "/ops/ledger/statement");
    await ql.getByTestId("statement-closing").waitFor();
    await caption(ql, null, "Bảng kê đại lý: số dư đầu, các dòng phát sinh, số dư cuối.");
    await pause(ql, 4000);
    const download = ql.waitForEvent("download");
    await ql.getByRole("link", { name: "Xuất Excel (.xlsx)" }).click();
    const file = (await download).suggestedFilename();
    await caption(ql, true, `Xuất Excel: ${file}. Xuất file cần nhập lại mã 2 bước.`);
    await pause(ql, 4000);
  }, state);
});
