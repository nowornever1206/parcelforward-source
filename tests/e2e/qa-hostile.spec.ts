import { execFileSync } from "node:child_process";
import { request as httpsRequest } from "node:https";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openNewOrder } from "./helpers";

// Bad days and silly questions (owner request 17/12/2026), asked of the Docker test stack: the real gate (Caddy),
// the app in production mode and PostgreSQL with row-level security.
//   docker compose -f docker/compose.yml up -d --build
//   QA_HOSTILE=1 E2E_BASE_URL=https://localhost:8443 npx playwright test qa-hostile --project=desktop-chrome --workers=1
// It locks the demo account tx02 for 15 minutes (lockout test) and leaves junk orders behind: test stack only.
test.skip(!process.env.QA_HOSTILE || !process.env.E2E_BASE_URL, "set QA_HOSTILE=1 and E2E_BASE_URL (Docker test stack)");
test.skip(({ browserName, isMobile }) => browserName !== "chromium" || !!isMobile, "desktop Chromium");
test.use({ ignoreHTTPSErrors: true }); // Caddy's own certificate on localhost

const BASE = new URL(process.env.E2E_BASE_URL ?? "https://localhost:8443");
const GATE_SECRET = "docker-test-only-sla-secret-0123"; // docker/compose.yml, test value

// Sends the path exactly as written (Playwright and fetch tidy "..", "//" and "%2f" away before sending).
function raw(method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve) => {
    const req = httpsRequest({ host: BASE.hostname, port: BASE.port || 443, method, path, headers: { host: BASE.host, ...headers }, rejectUnauthorized: false, timeout: 15_000 }, (res) => {
      let body = "";
      res.on("data", (c) => { if (body.length < 300_000) body += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on("error", () => resolve({ status: 0, body: "", headers: {} }));
    req.on("timeout", () => req.destroy());
    req.end();
  });
}

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("cổng: lệnh định kỳ không gọi được từ ngoài, dù có mã bí mật và viết đường dẫn kiểu nào", async () => {
  // Control: from inside the app's own container the secret works, so a 2xx through the gate would be a real hole.
  const inside = execFileSync("docker", ["exec", "harmony-test-app-1", "node", "-e",
    `fetch("http://127.0.0.1:3000/api/c-sla",{method:"POST",headers:{authorization:"Bearer ${GATE_SECRET}"}}).then(r=>console.log(r.status))`], { encoding: "utf8" }).trim();
  expect(inside, "bộ dò: gọi từ trong máy phải được").toBe("200");

  const paths = [
    "/api/c-sla", "/api/c-sla/", "/api/c-sla/x", "/API/C-SLA", "/api/C-sla", "/api//c-sla", "//api/c-sla", "/api/./c-sla", "/./api/c-sla",
    "/api/x/../c-sla", "/api/c-sla%2f", "/api/c-sla%2F..", "/api/%63-sla", "/api%2fc-sla", "/api/c-sla;x=1", "/api/c-sla%00", "/api/c-sla%20", "/api/c-sla%09",
    "/api/c-sla?x=1", "/api/c-sla#x", "/api/c-sla.json", "/api/c-sla/.", "/api/c-sla/..;/c-sla", "/api\\c-sla", "/ops/../api/c-sla",
    "/api/c-media/purge", "/api/c-media/Purge", "/api/c-media/%70urge", "/api/c-media//purge", "/api/c-media/x/../purge", "/api/c-media/purge/",
    "/api/c-backup", "/api/C-backup", "/api/c-backup/",
  ];
  const through: string[] = [];
  for (const p of paths) for (const m of ["GET", "POST"]) {
    const r = await raw(m, p, { authorization: `Bearer ${GATE_SECRET}`, "content-length": "0" });
    if (r.status >= 200 && r.status < 300) through.push(`${m} ${p} → ${r.status} ${r.body.slice(0, 80)}`);
    if (r.status >= 500) through.push(`${m} ${p} → ${r.status} (lỗi máy chủ)`);
  }
  expect(through, "đường nội bộ lọt qua cổng").toEqual([]);
});

test("cổng: tiêu đề bảo vệ, cookie, không lộ công nghệ, không nhận tên miền lạ", async ({ browser }) => {
  const bad: string[] = [];
  for (const p of ["/", "/login", "/track"]) {
    const r = await raw("GET", p);
    const h = r.headers;
    const csp = String(h["content-security-policy"] ?? "");
    if (!/script-src[^;]*'nonce-/.test(csp)) bad.push(`${p}: CSP không có nonce cho script`);
    if (/script-src[^;]*'unsafe-inline'(?![^;]*'nonce-)/.test(csp)) bad.push(`${p}: CSP cho phép script inline`);
    if (!/frame-ancestors 'none'/.test(csp) && h["x-frame-options"] !== "DENY") bad.push(`${p}: trang có thể bị nhúng khung`);
    if (h["x-content-type-options"] !== "nosniff") bad.push(`${p}: thiếu nosniff`);
    if (!h["strict-transport-security"]) bad.push(`${p}: thiếu HSTS`);
    if (h["x-powered-by"]) bad.push(`${p}: lộ x-powered-by ${h["x-powered-by"]}`);
  }
  // A request for another site name must not be served as ours, and redirects must not point where a header says.
  const other = await raw("GET", "/ops", { host: "evil.example" });
  if (other.status >= 200 && other.status < 400 && /evil\.example/.test(String(other.headers.location ?? "") + other.body)) bad.push(`Host lạ được phản chiếu: ${other.status} ${other.headers.location}`);
  const fwd = await raw("GET", "/ops", { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" });
  if (/evil\.example/.test(String(fwd.headers.location ?? ""))) bad.push(`X-Forwarded-Host điều khiển chuyển hướng: ${fwd.headers.location}`);
  for (const m of ["TRACE", "PUT", "DELETE", "PATCH"]) {
    const r = await raw(m, "/ops");
    if (r.status >= 500 || (r.status >= 200 && r.status < 300 && m !== "PUT")) bad.push(`${m} /ops → ${r.status}`);
  }
  // Session cookie flags, read from a real sign-in.
  const page = await as(browser, "kho01@demo.test");
  const c = (await page.context().cookies()).find((x) => x.name === "pf_session");
  if (!c) bad.push("không thấy cookie pf_session sau khi đăng nhập");
  else {
    if (!c.httpOnly) bad.push("pf_session không HttpOnly");
    if (!c.secure) bad.push("pf_session không Secure");
    if (c.sameSite === "None") bad.push("pf_session SameSite=None");
  }
  await page.context().close();
  expect(bad).toEqual([]);
});

test("giả chủ: đăng nhập thử kiểu test, cookie bịa, nhân viên kho mở trang của chủ", async ({ browser }) => {
  const bad: string[] = [];
  // The test-only fake Google sign-in must be dead in production mode.
  const fake = await raw("GET", "/api/auth/google/start?fake=owner%40demo.test&next=%2Fdon-cua-toi");
  if (/pf_khach=/.test(String(fake.headers["set-cookie"] ?? ""))) bad.push("?fake= vẫn đăng nhập được ở chế độ production");

  const cookies = ["pf_session=admin", "pf_session=1", "pf_session=" + "A".repeat(6000), "pf_session=..%2f..%2f", "pf_session=%00", "pf_session=null; pf_khach=null", "pf_khach=" + "a".repeat(64),
    "pf_session=eyJhbGciOiJub25lIn0.eyJyb2xlIjoiYWRtaW4ifQ.", "pf_session='%20OR%201=1--"];
  for (const cookie of cookies) for (const p of ["/ops", "/ops/audit", "/ops/accounts", "/api/c-report", "/api/c-media/1", "/print/c/sheet"]) {
    const r = await raw("GET", p, { cookie });
    const label = `${cookie.slice(0, 30)} ${p}`;
    if (r.status >= 500) bad.push(`${label} → ${r.status}`);
    if (r.status === 200 && !/NEXT_REDIRECT;replace;\/login|đăng nhập/i.test(r.body)) bad.push(`${label} → 200 mà không đòi đăng nhập`);
  }

  // Control first: the owner opens these pages. Then the warehouse account must be turned away from each.
  const ownerOnly = ["/ops/audit", "/ops/accounts", "/ops/settings", "/ops/privacy", "/ops/routes", "/ops/bang-gia"];
  const owner = await as(browser, "owner@demo.test");
  const opens: string[] = [];
  for (const p of ownerOnly) { await open(owner, p); if (new URL(owner.url()).pathname === p) opens.push(p); }
  expect(opens.length, "bộ dò: chủ phải mở được các trang này").toBeGreaterThanOrEqual(4);
  await owner.context().close();
  for (const email of ["kho01@demo.test", "tx01@demo.test"]) {
    const page = await as(browser, email);
    for (const p of opens) {
      await open(page, p).catch(() => {});
      const here = new URL(page.url()).pathname;
      if (here === p && !(await page.getByText(/không có quyền|không tìm thấy/i).count())) bad.push(`${email} mở được ${p}`);
    }
    for (const f of ["/api/c-report", "/api/c-report?kind=orders", "/api/c-sla"]) {
      const r = await page.request.get(f, { maxRedirects: 0 }).catch(() => null);
      if (r && r.status() === 200) bad.push(`${email} tải được ${f}`);
      if (r && r.status() >= 500) bad.push(`${email}: ${r.status()} ${f}`);
    }
    await page.context().close();
  }
  expect(bad).toEqual([]);
});

test("câu hỏi buồn cười: số điện thoại kỳ quặc, ô tìm kiếm có ký tự đại diện, địa chỉ trang toàn ký tự lạ", async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const bad: string[] = [];
  const page = await as(browser, "ql01@demo.test");
  page.on("pageerror", (e) => bad.push(`lỗi script: ${e.message.slice(0, 120)}`));
  page.on("response", (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });

  const phones = ["0", "-1", "09١٢٣٤٥٦٧٨", "+84 912 345 678 ext 9", "<script>alert(1)</script>", "' OR 1=1 --", "0912345678; drop table c_orders", "9".repeat(5000), "📦📦📦", "0912\u0000345678", "09 12 34 56 78", "１２３４５６７８９０", "0x912345678", "1e10", "null", "undefined", "${7*7}", "{{7*7}}"];
  for (const phone of phones) {
    await open(page, "/ops/orders");
    await openNewOrder(page);
    await page.getByLabel("SĐT người gửi").fill(phone);
    await page.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
    await page.locator('[data-testid="customer-link"], [role="alert"], .alert, .field-error').first().waitFor({ timeout: 8000 }).catch(() => {});
    const made = await page.getByTestId("customer-link").count();
    const told = await page.locator('[role="alert"], .alert, .field-error, :invalid').count();
    if (!made && !told) bad.push(`SĐT "${phone.slice(0, 30)}": không tạo đơn mà cũng không báo gì`);
    if (/alert\(1\)<\/script>/.test(await page.content()) && (await page.evaluate(() => document.querySelectorAll("script").length && [...document.querySelectorAll("script")].some((s) => s.textContent === "alert(1)")))) bad.push(`SĐT "${phone.slice(0, 30)}": chạy thành script`);
  }

  // Search: a wildcard must be read as a plain character, never "match everything".
  for (const term of ["%", "_", "%%%", "\\", "'", "\"", "a%' OR '1'='1", "\u0000", "🤡", " ", "-".repeat(100), "<img src=x onerror=alert(1)>", "../../etc/passwd"]) {
    await open(page, "/ops");
    const box = page.getByLabel("Tìm kiếm").filter({ visible: true }).first();
    await box.fill(term);
    await Promise.all([page.waitForNavigation({ timeout: 10_000 }).catch(() => {}), box.press("Enter")]);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    const rows = await page.locator('a[href^="/ops/orders/"]').count();
    if (/^[%_\\ ]+$/.test(term) && rows > 0 && /\/ops\/(search|orders\/)/.test(page.url()) && !/\/ops\/orders$/.test(new URL(page.url()).pathname)) bad.push(`tìm "${term}" trả về ${rows} đơn (ký tự đại diện được hiểu là "tất cả")`);
  }

  // Control for the loop above: a real order code must lead to that order. Behind the gate the search answered with
  // a redirect to the app's inner address (https://0.0.0.0:3000/...), which the browser refused: search did nothing.
  const real = execFileSync("docker", ["exec", "harmony-test-db-1", "psql", "-U", "postgres", "-d", "consolidation", "-Atc",
    "select code from c_orders where agency_id = 1 and status = 'delivered' order by code limit 1"], { encoding: "utf8" }).trim();
  await open(page, "/ops");
  const box = page.getByLabel("Tìm kiếm").filter({ visible: true }).first();
  await box.fill(real);
  await Promise.all([page.waitForURL(new RegExp(`/ops/orders/${real}`), { timeout: 15_000 }).catch(() => {}), box.press("Enter")]);
  if (!page.url().includes(`/ops/orders/${real}`)) bad.push(`tìm mã đơn có thật ${real} không mở được đơn (đang ở ${page.url()})`);
  const sr = await page.request.post("/ops/search", { form: { q: real }, maxRedirects: 0, failOnStatusCode: false });
  if (/0\.0\.0\.0|127\.0\.0\.1|:3000/.test(sr.headers()["location"] ?? "")) bad.push(`tìm kiếm chuyển hướng tới địa chỉ bên trong: ${sr.headers()["location"]}`);

  // Addresses nobody types on purpose.
  const junk = ["💩", "%00", "..%2f..%2fetc%2fpasswd", "<script>alert(1)</script>", "'%20OR%201=1--", "A".repeat(3000), "-1", "0", "null", "%E0%A4%A", "01-000128%0d%0aSet-Cookie:x=1", "{{7*7}}"];
  for (const base of ["/ops/orders/", "/ops/boxes/", "/ops/trips/", "/ops/bags/", "/ops/handovers/", "/ops/pickup/", "/print/c/order/", "/print/c/box/", "/print/c/bill/", "/track/", "/k/", "/api/c-media/", "/api/c-report/order/"]) {
    for (const j of junk) {
      const r = await page.request.get(base + j, { maxRedirects: 0, failOnStatusCode: false }).catch(() => null);
      if (!r) continue;
      if (r.status() >= 500) bad.push(`${r.status()} ${base}${j.slice(0, 30)}`);
      if (r.headers()["set-cookie"]?.includes("x=1")) bad.push(`chèn được tiêu đề qua ${base}`);
      if (/alert\(1\)<\/script>/.test(await r.text().catch(() => "")) && !/&lt;script/.test(await r.text().catch(() => ""))) bad.push(`${base}: phản chiếu script chưa mã hóa`);
    }
  }
  await page.context().close();
  expect([...new Set(bad)]).toEqual([]);
});

test("ảnh và tệp: người lạ không lấy được tệp nào bằng cách đoán số, không tải tệp lên được", async ({ browser }) => {
  const bad: string[] = [];
  for (const id of [...Array.from({ length: 40 }, (_, i) => String(i + 1)), "0", "-1", "999999999999999999999", "1.5", "1;2", "abc", "../1", "1%00"]) {
    const r = await raw("GET", `/api/c-media/${id}`);
    if (r.status === 200) bad.push(`người lạ tải được /api/c-media/${id}`);
    if (r.status >= 500) bad.push(`${r.status} /api/c-media/${id}`);
    const old = await raw("GET", `/api/media/${id}`);
    if (old.status === 200) bad.push(`người lạ tải được /api/media/${id}`);
    if (old.status >= 500) bad.push(`${old.status} /api/media/${id}`);
  }
  for (const p of ["/api/c-media?owner=order:AAAA-BBBB-C&purpose=other", "/api/c-media?token=x&purpose=declare", "/api/media"]) {
    const r = await raw("POST", p, { "content-type": "image/jpeg", "content-length": "0" });
    if (r.status >= 200 && r.status < 300) bad.push(`người lạ tải tệp lên được: ${p} → ${r.status}`);
    if (r.status >= 500) bad.push(`${r.status} POST ${p}`);
  }
  // A signed-in driver of agency 01 walks the same numbers: every file it gets must be one it is allowed to see.
  // (Fresh stack: there are no files yet, so any 200 here is worth a look.)
  const tx = await as(browser, "tx01@demo.test");
  for (let i = 1; i <= 40; i++) {
    const r = await tx.request.get(`/api/c-media/${i}`, { failOnStatusCode: false }).catch(() => null);
    if (r && r.status() >= 500) bad.push(`tài xế: ${r.status()} /api/c-media/${i}`);
  }
  // Wrong kinds of file through the real upload door.
  for (const [type, body] of [["text/html", "<script>alert(1)</script>"], ["image/svg+xml", "<svg onload=alert(1)>"], ["application/x-msdownload", "MZ"], ["image/jpeg", ""]] as const) {
    const r = await tx.request.post("/api/c-media?owner=order:AAAA-BBBB-C&purpose=other", { headers: { "content-type": type }, data: body, failOnStatusCode: false }).catch(() => null);
    if (r && r.status() >= 200 && r.status() < 300) bad.push(`nhận tệp ${type} cho một đơn không có thật`);
    if (r && r.status() >= 500) bad.push(`${r.status()} khi tải ${type}`);
  }
  await tx.context().close();
  expect(bad).toEqual([]);
});

test("chuyển hướng: không đưa người dùng sang trang lạ; bấm Back sau khi đăng xuất không còn thấy dữ liệu", async ({ browser }) => {
  const bad: string[] = [];
  for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", "/%2f%2fevil.example", "javascript:alert(1)", "/don-cua-toi%0d%0aLocation:%20https://evil.example", "///evil.example/%2e%2e"]) {
    for (const p of [`/api/auth/google/start?next=${encodeURIComponent(next)}`, `/login?next=${encodeURIComponent(next)}`, `/api/auth/google/callback?state=x&code=y&next=${encodeURIComponent(next)}`]) {
      const r = await raw("GET", p);
      const loc = String(r.headers.location ?? "");
      if (/^(https?:)?\/\/evil\.example|^javascript:/i.test(loc)) bad.push(`${p.slice(0, 60)} → ${loc}`);
      // 503 on the Google start route = Google keys not set on this stack (the app says so and sends nobody anywhere).
      if (r.status >= 500 && !(r.status === 503 && /chưa được cấu hình/.test(r.body))) bad.push(`${r.status} ${p.slice(0, 60)}`);
    }
  }
  const page = await as(browser, "kho01@demo.test");
  await open(page, "/ops/orders");
  const cache = (await page.request.get("/ops/orders")).headers()["cache-control"] ?? "";
  if (!/no-store|private/.test(cache)) bad.push(`/ops/orders cho phép lưu đệm: "${cache}"`);
  await page.getByRole("button", { name: "Đăng xuất" }).filter({ visible: true }).first().click();
  await page.waitForURL(/\/login/, { timeout: 15_000 }).catch(() => {});
  await page.goBack().catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  if (new URL(page.url()).pathname.startsWith("/ops") && (await page.locator('a[href^="/ops/orders/"]').count())) bad.push("sau khi đăng xuất, bấm Back vẫn thấy danh sách đơn");
  await page.context().close();
  expect(bad).toEqual([]);
});

test("thử sai mật khẩu: đổi địa chỉ giả trong tiêu đề không né được khóa tạm", async ({ browser }) => {
  test.setTimeout(3 * 60_000);
  // Start from clean counters so the test repeats (test database only).
  execFileSync("docker", ["exec", "harmony-test-db-1", "psql", "-U", "postgres", "-d", "consolidation", "-qc", "delete from c_attempts"]);
  let locked = 0;
  for (let i = 1; i <= 8; i++) {
    // A new browser each time, each claiming a different address: only the gate's view of the address may count.
    const ctx = await browser.newContext({ ...test.info().project.use, ignoreHTTPSErrors: true, extraHTTPHeaders: { "x-forwarded-for": `203.0.113.${i}`, "x-real-ip": `203.0.113.${i}`, "cf-connecting-ip": `203.0.113.${i}` } });
    const page = await ctx.newPage();
    await open(page, "/login");
    await page.getByLabel("Email").fill("tx02@demo.test");
    await page.getByLabel("Mật khẩu").fill(`wrong-password-${i}`);
    await page.getByRole("button", { name: "Đăng nhập" }).click();
    const said = page.getByText(/tạm khóa|quá nhiều lần|không đúng/).first();
    await said.waitFor({ timeout: 15_000 }).catch(() => {});
    if (/tạm khóa|quá nhiều lần/.test((await said.textContent().catch(() => "")) ?? "")) locked = locked || i;
    await ctx.close();
  }
  console.log(`[hostile] khóa tạm bật ở lần thử thứ ${locked || "(không bật)"}`);
  expect(locked, "sau 5 lần sai phải khóa, dù tiêu đề địa chỉ đổi liên tục").toBeGreaterThan(0);
  expect(locked).toBeLessThanOrEqual(6);
});
