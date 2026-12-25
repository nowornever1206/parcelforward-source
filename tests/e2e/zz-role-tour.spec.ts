import { test } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { caption, enter, pause, visit } from "./tour";

// Demo tour for the owner's review, not a regression test: one video per role, from the entry page.
// Each stop shows a short caption (what this role may do) and tries a screen it must NOT reach; the caption
// says "bị chặn" only when the app really refused. Run: TOUR=1 npx playwright test -c playwright.video.config.ts tests/e2e/zz-role-tour.spec.ts
test.skip(!process.env.TOUR, "demo tour: set TOUR=1");
test.setTimeout(300_000);

const ROLES: { email: string; who: string; home: string; stops: [string, string, string][] }[] = [
  { email: "owner@demo.test", who: "Chủ hệ thống", home: "Chủ: thấy mọi đại lý, mọi đơn, toàn bộ báo cáo.", stops: [
    ["/ops/accounts", "Tạo đại lý và tài khoản (có 2 bước).", ""],
    ["/ops/routes", "Chỉ chủ đặt tuyến và giá gom.", ""],
    ["/ops/audit", "Chỉ chủ xem nhật ký truy cập.", ""],
  ] },
  { email: "ql01@demo.test", who: "Quản lý đại lý 01", home: "Quản lý: chỉ thấy đại lý 01, tên/SĐT khách bị che.", stops: [
    ["/ops/orders", "Tạo đơn, báo giá, thu tiền, nhả đơn bị chặn.", ""],
    ["/ops/accounts", "Thêm nhân viên của đại lý mình.", ""],
    ["/ops/routes", "", "Tuyến & giá gom: chỉ chủ hệ thống."],
    ["/ops/audit", "", "Nhật ký truy cập: chỉ chủ hệ thống."],
  ] },
  { email: "kho01@demo.test", who: "Nhân viên kho 01", home: "Kho: việc của đại lý 01, thông tin khách bị che.", stops: [
    ["/ops/boxes", "Nhận, kiểm mù, đóng thùng, niêm phong, in tem.", ""],
    ["/ops/incidents", "Báo sự cố có ảnh, gắn người giữ hàng.", ""],
    ["/ops/accounts", "", "Tài khoản: chỉ quản lý và chủ."],
    ["/ops/ledger", "", "Công nợ: chỉ quản lý và chủ."],
  ] },
  { email: "tx01@demo.test", who: "Tài xế 01", home: "Tài xế: chỉ thấy mã, số lượng, tuyến. Không tên/SĐT khách.", stops: [
    ["/ops/trips", "Chỉ mở chuyến và kiện mình đang giữ.", ""],
    ["/ops/boxes", "", "Thùng: tài xế không vào. Quyền hết khi bàn giao xong."],
    ["/ops/accounts", "", "Tài khoản: tài xế không vào."],
  ] },
  { email: "doitac@demo.test", who: "Đối tác trung chuyển", home: "Đối tác: chỉ thấy mã thùng của chuyến mình. Ẩn người gửi, đại lý gốc.", stops: [
    ["/partner/trips", "Nhận thùng (số niêm phong + ảnh), báo kết quả giao.", ""],
    ["/ops", "", "Khu nhân viên: đối tác không vào."],
  ] },
];

for (const r of ROLES) {
  test(`tour: ${r.who}`, async ({ page }) => {
    await enter(page, r.email, r.who);
    await page.waitForTimeout(800);
    await caption(page, null, r.home);
    await pause(page, 4000);
    for (const [path, allowed, blocked] of r.stops) await visit(page, path, allowed, blocked);
  });
}

test("tour: Khách (link, không tài khoản)", async ({ browser, page }) => {
  // The link is made quietly (not recorded) by the manager.
  const ctx = await browser.newContext({ ...test.info().project.use, recordVideo: undefined });
  const ql = await ctx.newPage();
  await login(ql, { email: "ql01@demo.test", password: DEMO_PASSWORD });
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912 888 999");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();
  await ctx.close();

  await open(page, "/");
  await caption(page, null, "Khách không cần tài khoản: mở link nhân viên gửi.");
  await pause(page, 3000);
  await openLink(page, new URL(link).pathname, "0912 888 999");
  await caption(page, true, "Khách khai hàng, nhận báo giá, đồng ý điều khoản. Chỉ sửa được trước khi kho kiểm.");
  await pause(page, 4500);
  await visit(page, "/ops/orders", "", "Khu nhân viên: khách bị đưa về trang đăng nhập.");
});
