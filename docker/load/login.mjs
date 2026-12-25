// Signs the demo accounts in on the Docker test stack with a real browser and writes their session cookies for
// ramp.mjs. Test accounts only (src/server/c/seed.ts); the stack uses Caddy's own certificate, hence ignoreHTTPSErrors.
//   node docker/load/login.mjs https://localhost:8443 <out.json>
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const [base, out] = process.argv.slice(2);
const PASSWORD = "e2e-demo-password-1", TOTP_SECRET = "KRSXG5CTMVRXEZLUMUZDAMRWGE2DAMBQ";
const ACCOUNTS = [
  { name: "chủ", email: "owner@demo.test", paths: ["/ops", "/ops/orders", "/ops/boxes", "/ops/trips", "/ops/ledger", "/ops/audit", "/ops/accounts"] },
  { name: "quản lý 01", email: "ql01@demo.test", paths: ["/ops", "/ops/orders", "/ops/boxes", "/ops/handovers", "/ops/incidents", "/ops/ledger"] },
  { name: "kho 01", email: "kho01@demo.test", paths: ["/ops", "/ops/orders", "/ops/scan", "/ops/boxes", "/ops/handovers"] },
  { name: "tài xế 01", email: "tx01@demo.test", paths: ["/ops", "/ops/trips", "/ops/handovers"] },
  { name: "quản lý 02", email: "ql02@demo.test", paths: ["/ops", "/ops/orders", "/ops/boxes", "/ops/ledger"] },
];

function totp(secret, step) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "")) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", key).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

const browser = await chromium.launch();
const users = [{ name: "chưa đăng nhập", cookie: "", paths: ["/", "/login", "/track", "/api/health"] }];
for (const a of ACCOUNTS) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.goto(base + "/login");
  await page.waitForSelector('html[data-hydrated="true"]');
  await page.getByLabel("Email").fill(a.email);
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  const otp = page.locator("#login-otp");
  await Promise.race([page.waitForURL(/\/(ops|partner)/), otp.waitFor()]);
  if (await otp.isVisible()) {
    // One code works once per account: wait for a fresh 30 s step so an earlier run cannot have used it.
    await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 500);
    await otp.fill(totp(TOTP_SECRET, Math.floor(Date.now() / 30_000)));
    await page.getByRole("button", { name: "Đăng nhập" }).click();
    await page.waitForURL(/\/(ops|partner)/, { timeout: 30_000 });
  }
  users.push({ name: a.name, paths: a.paths, cookie: (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ") });
  console.log(`đã đăng nhập: ${a.name}`);
  await ctx.close();
}
await browser.close();
writeFileSync(out, JSON.stringify(users, null, 1));
