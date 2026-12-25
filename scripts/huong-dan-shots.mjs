// Captures 360 px phone screenshots for docs/huong-dan-vai/ (one or two per role).
// Needs a running server with the demo accounts seeded (SEED_DEMO_PASSWORD), for example:
//   BASE=http://localhost:3214 DEMO_PASSWORD=<demo password> node scripts/huong-dan-shots.mjs
// Uses only demo data (agencies 01/02, demo accounts). Images are small JPEGs.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3214";
const PASSWORD = process.env.DEMO_PASSWORD ?? "e2e-demo-password-1"; // test-only value from tests/e2e/env.ts
const OUT = "docs/huong-dan-vai/img";
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const viewport = { width: 360, height: 740 };

async function page() {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: "vi-VN" });
  return ctx.newPage();
}
async function go(p, url) {
  await p.goto(BASE + url);
  await p.waitForSelector('html[data-hydrated="true"]').catch(() => {});
  await p.waitForLoadState("networkidle");
}
async function shot(p, name) {
  await p.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 }).catch(() => {});
  await p.screenshot({ path: `${OUT}/${name}.jpg`, type: "jpeg", quality: 55 });
  console.log("saved", name);
}
async function as(email) {
  const p = await page();
  await go(p, "/login");
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Mật khẩu").fill(PASSWORD);
  await p.getByRole("button", { name: "Đăng nhập" }).click();
  await p.waitForURL(/\/(ops|partner|wh|admin)$/);
  return p;
}

const login = await page();
await go(login, "/login");
await shot(login, "dang-nhap");

const owner = await as("owner@demo.test");
await go(owner, "/ops");
await shot(owner, "chu-he-thong-tong-quan");
await go(owner, "/ops/trips");
await shot(owner, "chu-he-thong-chuyen");

const ql = await as("ql01@demo.test");
await go(ql, "/ops/orders");
await ql.getByLabel("SĐT người gửi").fill("0911222333");
await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
const link = (await ql.getByTestId("customer-link").textContent()).trim();
await ql.getByTestId("customer-link").scrollIntoViewIfNeeded();
await shot(ql, "quan-ly-tao-don");

const kho = await as("kho01@demo.test");
await go(kho, "/ops/boxes");
await shot(kho, "kho-thung");

const tx = await as("tx01@demo.test");
await go(tx, "/ops/scan");
await shot(tx, "tai-xe-quet");

const xe = await as("xegom@demo.test");
await go(xe, "/ops/handovers");
await shot(xe, "xe-gom-ban-giao");

const dt = await as("doitac@demo.test");
await shot(dt, "doi-tac-chuyen");

const kh = await page();
await go(kh, new URL(link).pathname);
await shot(kh, "khach-khai-bao");

await browser.close();
