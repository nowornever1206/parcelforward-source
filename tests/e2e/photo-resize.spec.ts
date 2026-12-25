import { expect, test } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open } from "./helpers";

// B10 / H2.5: a big phone photo is shrunk on the device (long edge ≤1600px, JPEG ~0.8) before upload,
// so what reaches the server is ≤500 KB. Chromium (canvas JPEG encoder; desktop + Android).
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "client-side resize measured on Chromium");

test("a 4000×3000 photo is resized on the device and uploads ≤500 KB", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, { email: "kho01@demo.test", password: DEMO_PASSWORD });
  await open(page, "/ops/boxes");
  await page.getByRole("button", { name: "Tạo thùng mới" }).click();
  await page.waitForURL(/\/ops\/boxes\/[^/]+$/);

  // A detailed 12 MP JPEG made in the browser (gradient + blocky noise) so it is several MB.
  const b64 = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 4000; c.height = 3000;
    const g = c.getContext("2d")!;
    const grad = g.createLinearGradient(0, 0, 4000, 3000);
    grad.addColorStop(0, "#c33"); grad.addColorStop(1, "#33c");
    g.fillStyle = grad; g.fillRect(0, 0, 4000, 3000);
    // 6px random-colour tiles: texture like a real photo of a box (pure per-pixel noise would be
    // incompressible and unlike any camera picture).
    for (let y = 0; y < 3000; y += 6) for (let x = 0; x < 4000; x += 6) {
      g.fillStyle = `rgba(${(Math.random() * 255) | 0},${(Math.random() * 255) | 0},${(Math.random() * 255) | 0},0.25)`;
      g.fillRect(x, y, 6, 6);
    }
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.95));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const original = Buffer.from(b64, "base64");
  expect(original.length).toBeGreaterThan(2_000_000);

  // The first POST is the "prepare" step (asks where to upload); wait for the upload itself.
  const res = page.waitForResponse((r) => r.url().includes("/api/c-media") && r.request().method() === "POST" && r.request().headers()["x-upload-step"] !== "prepare");
  await page.getByTestId("seal-photo").setInputFiles({ name: "big.jpg", mimeType: "image/jpeg", buffer: original });
  const { id } = (await (await res).json()) as { id: string };
  await expect(page.getByText("Đã tải ảnh")).toBeVisible();
  // Read back what the server stored.
  const stored = await page.request.get(`/api/c-media/${id}`);
  expect(stored.ok()).toBe(true);
  const body = await stored.body();
  console.log(`photo: ${original.length} bytes on device -> ${body.length} bytes uploaded`);
  expect(body.length).toBeLessThanOrEqual(500 * 1024);

  // The uploaded file really is ≤1600 px on its long edge.
  const dims = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
    return [bmp.width, bmp.height];
  }, body.toString("base64"));
  expect(dims).toEqual([1600, 1200]);
});
