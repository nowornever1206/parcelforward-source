import { test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { inspectPhoto } from "./quote";
import { caption, enter, pause } from "./tour";

// Demo tour, not a regression test: one international order from start to finish, filmed as 8 short videos
// in story order, one per role action, each from the entry page (or straight to the screen for a role that
// already signed in earlier). Captions say what the role may do. Run:
//   TOUR=1 npx playwright test -c playwright.video.config.ts tests/e2e/zz-usecase-tour.spec.ts
test.skip(!process.env.TOUR, "demo tour: set TOUR=1");
test.setTimeout(900_000);

const jpeg = (name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(`fake-jpeg-${name}-${Math.random()}`) });
const OUT = join(process.cwd(), ".data", "video-r7");

async function scan(page: Page, label: string, code: string) {
  const box = page.getByLabel(label);
  await box.fill(code);
  await box.press("Enter");
}

// Sign in without filming; the session can then open a filmed context that starts already signed in.
async function quietState(browser: Browser, email: string) {
  const ctx = await browser.newContext({ ...test.info().project.use, recordVideo: undefined });
  const p = await ctx.newPage();
  await login(p, { email, password: DEMO_PASSWORD });
  const state = await ctx.storageState();
  await ctx.close();
  return state;
}

// One filmed take: run the steps, close the context (finishes the file), keep it under OUT/name.mp4-source.
async function take(browser: Browser, name: string, steps: (p: Page, ctx: BrowserContext) => Promise<void>, state?: Awaited<ReturnType<typeof quietState>>) {
  mkdirSync(OUT, { recursive: true });
  const ctx = await browser.newContext({ ...test.info().project.use, ...(state ? { storageState: state } : {}) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(30_000);
  const video = p.video()!;
  await steps(p, ctx);
  await ctx.close();
  await video.saveAs(join(OUT, `${name}-${test.info().project.name}.webm`));
}

test("tour: một đơn quốc tế từ đầu đến cuối", async ({ browser }) => {
  let link = "";
  let code = "";
  let pin = "";
  let tracking = "";

  // 1. Manager makes the order and gets the customer link.
  await take(browser, "1-quan-ly-tao-don", async (p) => {
    await enter(p, "ql01@demo.test", "Quản lý đại lý 01");
    await caption(p, null, "Quản lý: tạo đơn cho khách của đại lý mình.");
    await pause(p, 2500);
    await open(p, "/ops/orders");
    await openNewOrder(p);
    await p.getByLabel("SĐT người gửi").fill("0912 666 777");
    await p.getByLabel("Tuyến").selectOption({ label: "Quốc tế" });
    await caption(p, null, "Nhập SĐT người gửi, chọn tuyến Quốc tế.");
    await pause(p, 2500);
    await p.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
    link = (await p.getByTestId("customer-link").textContent())!.trim();
    await caption(p, true, "Có link khai báo. Gửi cho khách, khách không cần tài khoản.");
    await pause(p, 3500);
  });

  // 2. Customer declares on the link.
  const customerCtx = await browser.newContext({ ...test.info().project.use });
  const c = await customerCtx.newPage();
  c.setDefaultTimeout(30_000);
  const customerVideo = c.video()!;
  await open(c, "/");
  await caption(c, null, "Khách: mở link do nhân viên gửi, đăng nhập bằng tài khoản Google.");
  await pause(c, 2500);
  await openLink(c, new URL(link).pathname, "0912 666 777");
  code = (await c.getByTestId("order-code").textContent())!.trim();
  await caption(c, null, "Khách tự khai: số kiện, cân nặng, món hàng, người nhận ở nước ngoài.");
  await pause(c, 2500);
  await declareOrder(c, {
    weight: "4", items: [["Ao dai lua", "2"]], sendMode: "Tự mang tới", submit: false,
    intl: { country: "US", street: "100 Main St", city: "San Jose", state: "CA", postcode: "95112", value: "120" },
  });
  await caption(c, null, "Cam kết hàng hợp lệ, đồng ý chính sách dữ liệu, chụp ảnh gói hàng.");
  await pause(c, 2500);
  await c.getByRole("button", { name: "Gửi khai báo" }).click();
  await c.getByTestId("customer-status").waitFor();
  await caption(c, true, "Đã gửi. Chờ đại lý báo giá. Khách chỉ sửa được trước khi kho kiểm.");
  await pause(c, 3500);
  const customerState = await customerCtx.storageState(); // the link trusts this browser (cookie), as for a real customer
  await customerCtx.close();
  await customerVideo.saveAs(join(OUT, `2-khach-khai-bao-${test.info().project.name}.webm`));

  // 3. Manager quotes (already signed in earlier).
  const qlState = await quietState(browser, "ql01@demo.test");
  await take(browser, "3-quan-ly-bao-gia", async (p) => {
    await open(p, `/ops/orders/${code}`);
    await caption(p, null, "Quản lý thấy khai báo của khách (SĐT, địa chỉ bị che) và nhập cước báo giá.");
    await pause(p, 3000);
    await p.getByLabel("Cước báo giá (VND)").fill("850000");
    await p.getByRole("button", { name: "Gửi báo giá" }).click();
    await p.getByText("Đã gửi báo giá. Chờ khách xác nhận trên link.").waitFor();
    await caption(p, true, "Đã gửi báo giá. Chờ khách đồng ý trên link.");
    await pause(p, 3000);
  }, qlState);

  // 4. Customer accepts, gets the pickup PIN.
  await take(browser, "4-khach-dong-y", async (p) => {
    await openLink(p, new URL(link).pathname, "0912 666 777");
    await caption(p, null, "Khách thấy giá và các bước của đơn.");
    await pause(p, 2500);
    await p.getByLabel(/điều khoản dịch vụ/).check();
    await p.getByRole("button", { name: "Đồng ý báo giá" }).click();
    await p.getByText("Bạn đã đồng ý báo giá").waitFor();
    pin = (await p.getByTestId("pickup-pin").textContent())!.trim();
    await caption(p, true, "Đồng ý xong, khách nhận mã 6 số và QR. Đưa cho kho khi mang hàng tới.");
    await pause(p, 3500);
  }, customerState);

  // 5. Warehouse receives and checks (blind: no declared numbers).
  await take(browser, "5-kho-nhan-va-kiem", async (p) => {
    await enter(p, "kho01@demo.test", "Nhân viên kho 01");
    await caption(p, null, "Kho: nhận hàng, kiểm, đóng thùng. Thông tin khách bị che.");
    await pause(p, 2500);
    await open(p, "/ops/scan");
    await scan(p, "Mã cần quét", `PK:${code}:${pin}`);
    await p.waitForURL(new RegExp(`/ops/pickup/${code}$`));
    await caption(p, null, "Quét QR của khách: mở đúng đơn, mã nhận hàng tự điền.");
    await pause(p, 2500);
    await scan(p, "Quét tem kiện", `${code}-P1`);
    await p.getByRole("button", { name: "Xác nhận đã nhận đủ 1 kiện" }).click();
    await p.waitForURL(new RegExp(`/ops/orders/${code}$`));
    await p.getByRole("button", { name: "Bắt đầu kiểm" }).click();
    await caption(p, null, "Kiểm mù: kho không thấy số khách khai, phải đếm và chụp ảnh.");
    await pause(p, 2500);
    await inspectPhoto(p);
    await p.getByLabel("Số kiện đếm được").fill("1");
    await p.getByLabel("Số món đếm được").fill("2");
    await p.getByLabel("Cân thực (kg)").fill("4");
    await p.getByRole("button", { name: "Lưu kết quả kiểm" }).click();
    await p.getByTestId("order-status").getByText(/Đã kiểm/).waitFor();
    await caption(p, true, "Đã kiểm. Từ đây khách và kho không sửa nữa, chỉ quản lý.");
    await pause(p, 3500);
  });

  // The owner opens the international trip quietly (no partner), the box is built next.
  const ownerCtx = await browser.newContext({ ...test.info().project.use, recordVideo: undefined });
  const owner = await ownerCtx.newPage();
  await login(owner, { email: "owner@demo.test", password: DEMO_PASSWORD });
  await open(owner, "/ops/trips");
  await owner.getByLabel("Tuyến").selectOption({ label: "Quốc tế" });
  await owner.getByLabel("Tài xế xe gom").selectOption({ label: "Tài xế xe gom" });
  await owner.getByRole("button", { name: "Tạo chuyến" }).click();
  await owner.waitForURL(/\/ops\/trips\/TR-/);
  const trip = owner.url().split("/").pop()!;
  await ownerCtx.close();

  // 6. Warehouse boxes, seals, hands to the courier.
  let boxCode = "";
  let ext = "";
  let loadId = "";
  await take(browser, "6-kho-dong-thung", async (p) => {
    await enter(p, "kho01@demo.test", "Nhân viên kho 01");
    await open(p, "/ops/boxes");
    await p.getByLabel("Tuyến của thùng").selectOption({ label: "Quốc tế" });
    await p.getByRole("button", { name: "Tạo thùng mới" }).click();
    await p.waitForURL(/\/ops\/boxes\/01-/);
    boxCode = (await p.getByTestId("box-code").textContent())!.trim();
    ext = (await p.getByTestId("box-ext").textContent())!.trim();
    await caption(p, null, "Tạo thùng. Mã thùng bắt đầu bằng mã đại lý nên không trùng.");
    await pause(p, 2500);
    await p.getByLabel("Số kiện bỏ vào").fill("1");
    await scan(p, "Mã đơn hoặc tem kiện", code);
    await p.getByTestId("box-items").getByText(code).waitFor();
    await p.getByLabel("Cân (kg)").fill("4");
    await p.getByLabel("Dài (cm)").fill("30");
    await p.getByLabel("Rộng (cm)").fill("30");
    await p.getByLabel("Cao (cm)").fill("30");
    await p.getByRole("button", { name: "Lưu cân đo" }).click();
    await p.getByText("Đã lưu cân đo.").waitFor();
    await caption(p, null, "Quét đơn vào thùng, cân đo, nhập số niêm phong và chụp ảnh tem.");
    await pause(p, 2500);
    await p.getByLabel("Số niêm phong (seal)").fill("SEAL-QT-1");
    await p.getByTestId("seal-photo").setInputFiles(jpeg("seal.jpg"));
    await p.getByText("Đã tải ảnh").waitFor();
    await p.getByRole("button", { name: "Niêm phong thùng" }).click();
    await p.getByTestId("box-status").getByText(/Đã niêm phong/).waitFor();
    await caption(p, true, "Đã niêm phong. Thùng sẵn sàng giao cho xe gom.");
    await pause(p, 2500);
    await open(p, "/ops/handovers/new");
    await p.getByLabel("Chuyến gom").selectOption(trip);
    await p.getByLabel(new RegExp(boxCode)).check();
    await p.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
    await p.waitForURL(/\/ops\/handovers\/\d+$/);
    loadId = p.url().split("/").pop()!;
    await caption(p, true, "Phiếu bàn giao kho → xe gom. Cần cả hai bên cùng quét mới tính là đã giao.");
    await pause(p, 3500);
  });

  // 7. Courier receives the box, then hands the trip to the carrier.
  await take(browser, "7-tai-xe-gom-giao-hang", async (p) => {
    await enter(p, "xegom@demo.test", "Tài xế xe gom");
    await caption(p, null, "Tài xế: chỉ thấy mã, số lượng, tuyến. Không tên, SĐT khách.");
    await pause(p, 2500);
    await open(p, `/ops/handovers/${loadId}`);
    await scan(p, "Mã cần nhận", ext);
    await p.getByText(`Đã nhận ${ext}`).waitFor();
    await caption(p, null, "Quét từng thùng. Thiếu thùng nào là báo đỏ ngay.");
    await pause(p, 2500);
    await p.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await p.getByTestId("handover-status").getByText(/Đã xác nhận/).waitFor();
    await open(p, `/ops/trips/${trip}`);
    tracking = `ELL${Date.now().toString().slice(-8)}`;
    await caption(p, null, "Chuyến quốc tế: giao thẳng cho hãng, chụp phiếu nhận và nhập mã vận đơn.");
    await pause(p, 2500);
    await p.getByTestId("ellie-receipt").setInputFiles(jpeg("ellie-receipt.jpg"));
    await p.getByText("Đã tải ảnh").waitFor();
    await p.getByLabel(`Mã vận đơn · đơn ${code}`).fill(tracking);
    await p.getByRole("button", { name: /Xác nhận đã giao hãng/ }).click();
    await p.getByTestId("ellie-trackings").getByText(`${code} → ${tracking}`).waitFor();
    await caption(p, true, "Đã giao hãng. Từ giờ tài xế hết quyền xem đơn này.");
    await pause(p, 3500);
  });

  // 8. Customer follows the order.
  await take(browser, "8-khach-theo-doi", async (p) => {
    await open(p, new URL(link).pathname);
    await p.waitForURL(new RegExp(`/track/${code}`));
    await caption(p, null, "Đơn xong: link đưa khách sang trang tra cứu (mã đơn + SĐT người gửi).");
    await pause(p, 2500);
    await p.getByLabel(/Số điện thoại/).fill("0912666777");
    await p.getByRole("button", { name: "Xem đơn" }).click();
    await p.getByTestId("track-status").getByText(/Đã giao hãng/).waitFor();
    await caption(p, true, "Khách thấy: Đã giao hãng và mã vận đơn. Không thấy dữ liệu nội bộ.");
    await pause(p, 4000);
  }, customerState);
});
