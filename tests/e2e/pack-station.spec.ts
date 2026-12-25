import { chromium, expect, test, type Browser } from "@playwright/test";
import { E2E_PORT, STAFF } from "./env";
import { writeQrSequence, writeQrVideo } from "./fakeCamera";
import { createOrder, login, open, uniquePhone, visible } from "./helpers";

// Chrome can replace the camera with a video file. We feed it a video of the order's QR code, so
// the packing station really scans, records, stamps and uploads. Chrome-only (WebKit has no fake camera).
// Unit 01: the legacy /wh packing station is retired (redirected to /ops). Kept, not run.
test.skip(true, "legacy single-warehouse screens retired by unit 01");
test.skip(({ browserName, isMobile }) => browserName !== "chromium" || isMobile, "fake camera: desktop Chromium only");

async function cameraBrowser(videoFile: string): Promise<Browser> {
  return chromium.launch({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${videoFile}`],
  });
}

test("packing station: scanning the order QR records a stamped packing video and saves it to the order", async ({ page }, info) => {
  const order = await createOrder(page, uniquePhone());
  const video = info.outputPath("order-qr.y4m");
  writeQrVideo(order.code, video);

  const browser = await cameraBrowser(video);
  const ctx = await browser.newContext({ baseURL: `http://localhost:${E2E_PORT}`, permissions: ["camera", "microphone"] });
  const wh = await ctx.newPage();
  await login(wh, STAFF);

  // Order reaches "inspecting" so packing makes sense.
  await open(wh, `/wh/orders/${order.code}`);
  await wh.getByRole("button", { name: "Xác nhận đã nhận 1 kiện" }).click();
  await wh.getByRole("button", { name: "Bắt đầu kiểm" }).click();
  await expect(wh.getByRole("button", { name: "Đánh dấu tất cả còn lại là đúng" })).toBeVisible();

  await open(wh, "/wh/pack");
  await wh.getByRole("button", { name: "Bật camera bàn đóng gói" }).click();

  // The QR in front of the camera starts the recording for that order, with the stamp.
  await expect(wh.getByTestId("pack-recording")).toContainText(order.code);
  await expect(wh.getByTestId("stamp-preview")).toContainText(`Đơn ${order.code}`);
  await expect(wh.getByTestId("stamp-preview")).toContainText(`NV: ${STAFF.name}`);
  await expect(wh.getByTestId("pack-recording")).toContainText("00:03"); // let it record a few seconds

  await wh.getByRole("button", { name: "Dừng & lưu" }).click();
  const item = wh.locator(".file-item", { hasText: `${order.code}-dong-goi-` });
  await expect(item).toContainText("Xong");

  // The same QR is still in view: it must not start a second recording by itself.
  await wh.waitForTimeout(3500);
  await expect(wh.getByTestId("pack-recording")).toHaveCount(0);

  // The video is attached to the order as its packing video, and is a real non-empty video file.
  await open(wh, `/wh/orders/${order.code}`);
  await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
  await expect(wh.getByText("1 video đóng gói")).toBeVisible();
  const href = await wh.getByRole("link", { name: "Xem" }).first().getAttribute("href");
  const res = await wh.request.get(href!);
  expect(res.ok()).toBe(true);
  expect(res.headers()["content-type"]).toMatch(/^video\//);
  expect((await res.body()).length).toBeGreaterThan(5_000);

  await browser.close();
});

test("packing station: a QR that is not an order shows an error and records nothing", async ({ page }, info) => {
  const video = info.outputPath("bad-qr.y4m");
  writeQrVideo("https://example.com/not-an-order", video);
  const browser = await cameraBrowser(video);
  const ctx = await browser.newContext({ baseURL: `http://localhost:${E2E_PORT}`, permissions: ["camera", "microphone"] });
  const wh = await ctx.newPage();
  await login(wh, STAFF);
  await open(wh, "/wh/pack");
  await wh.getByRole("button", { name: "Bật camera bàn đóng gói" }).click();
  await expect(wh.getByText("Mã QR không phải mã đơn trong hệ thống.")).toBeVisible();
  await expect(wh.getByTestId("pack-recording")).toHaveCount(0);
  await browser.close();
  void page;
});

// The packing loop: the camera stays on and three orders are scanned one after another, the way a
// packer works through a pile. Each order must end up with exactly one video of its own, stamped
// with its own code, and no video may land on a neighbouring order.
test("packing loop: three orders scanned one after another each get their own stamped video", async ({ page }, info) => {
  test.setTimeout(300_000);
  const codes: string[] = [];
  for (let i = 0; i < 3; i++) codes.push((await createOrder(page, uniquePhone())).code);
  const [a, b, c] = codes;

  const video = info.outputPath("loop-qr.y4m");
  writeQrSequence(video, [
    { text: a, seconds: 4 }, { text: null, seconds: 3 },
    { text: b, seconds: 4 }, { text: null, seconds: 3 },
    { text: c, seconds: 4 }, { text: null, seconds: 60 }, // long tail so the file does not loop back to A during the test
  ]);
  const browser = await cameraBrowser(video);
  const ctx = await browser.newContext({ baseURL: `http://localhost:${E2E_PORT}`, permissions: ["camera", "microphone"] });
  const wh = await ctx.newPage();
  await login(wh, STAFF);
  await open(wh, "/wh/pack");
  await wh.getByRole("button", { name: "Bật camera bàn đóng gói" }).click();

  for (const code of codes) {
    await expect(wh.getByTestId("pack-recording")).toContainText(code, { timeout: 45_000 });
    await expect(wh.getByTestId("stamp-preview")).toContainText(`Đơn ${code}`);
    await expect(wh.getByTestId("stamp-preview")).toContainText(`NV: ${STAFF.name}`);
  }
  // Scanning B closed A, scanning C closed B: both were uploaded in the background.
  for (const code of [a, b]) {
    await expect(wh.locator(".file-item", { hasText: `${code}-dong-goi-` })).toContainText("Xong");
  }
  await expect(wh.getByTestId("pack-recording")).toContainText("00:02"); // C has been recording a moment
  await wh.getByRole("button", { name: "Dừng & lưu" }).click();
  await expect(wh.locator(".file-item", { hasText: `${c}-dong-goi-` })).toContainText("Xong");
  await wh.waitForTimeout(3000);
  await expect(wh.getByTestId("pack-recording")).toHaveCount(0); // nothing restarts by itself
  await expect(wh.locator(".file-item")).toHaveCount(3); // exactly one video per order

  // Every order owns exactly one packing video, and it is a real video file.
  for (const code of codes) {
    await open(wh, `/wh/orders/${code}`);
    await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
    await visible(wh.getByRole("button", { name: "Bước tiếp" })).click();
    await expect(wh.getByText(/^1 video đóng gói$/)).toBeVisible();
    const links = wh.getByRole("link", { name: "Xem" });
    await expect(links).toHaveCount(1);
    const res = await wh.request.get((await links.first().getAttribute("href"))!);
    expect(res.ok()).toBe(true);
    expect(res.headers()["content-type"]).toMatch(/^video\//);
    expect((await res.body()).length).toBeGreaterThan(3_000);
  }
  await browser.close();
});
