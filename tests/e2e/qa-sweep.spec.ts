import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { declareOrder } from "./declare";
import { login, open, openLink, openNewOrder, signInCustomer } from "./helpers";

// QA sweep (owner request 17/12/2026): walk the whole site as every role, click at random, and check that the
// screen says "working" while the server is slow. It clicks anything it finds (creates boxes, cancels orders), so it
// runs only when asked and alone:  QA_SWEEP=1 npx playwright test qa-sweep --project=desktop-chrome --workers=1
test.skip(!process.env.QA_SWEEP, "QA sweep: set QA_SWEEP=1");
test.skip(({ browserName, isMobile }) => browserName !== "chromium" || !!isMobile, "QA sweep: desktop Chromium");

const SEED = Number(process.env.QA_SEED ?? 20261217);
const MARK = `Qabimat${Math.floor(Math.random() * 1e6)}`; // sender name only the owner may read
const PHONE = `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
let orderCode = "";

type Who = { name: string; email?: string; customer?: string };
const STAFF: Who[] = [
  { name: "quản lý 01", email: "ql01@demo.test" },
  { name: "kho 01", email: "kho01@demo.test" },
  { name: "tài xế 01", email: "tx01@demo.test" },
  { name: "quản lý 02", email: "ql02@demo.test" },
  { name: "đối tác", email: "doitac@demo.test" },
  { name: "khách khác", customer: "khach-la@e2e.test" },
  { name: "chưa đăng nhập" },
];

function watch(page: Page, who: string, trouble: string[]) {
  page.on("pageerror", (e) => trouble.push(`${who}: lỗi script ở ${new URL(page.url()).pathname}: ${e.message.slice(0, 160)}`));
  page.on("response", (r) => {
    // 503 from the Google start link = "Google sign-in is not set up" on a test server without Google keys.
    if (r.status() >= 500 && !r.url().includes("/api/auth/google/start")) trouble.push(`${who}: ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  page.on("dialog", (d) => d.dismiss().catch(() => {}));
}

async function session(browser: Browser, w: Who, trouble: string[]): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  await ctx.addInitScript(() => { window.print = () => {}; });
  const page = await ctx.newPage();
  if (w.email) await login(page, { email: w.email, password: DEMO_PASSWORD });
  else if (w.customer) await signInCustomer(page, "/", w.customer);
  watch(page, w.name, trouble); // after sign-in: only the walk itself is judged
  return page;
}

const text = (page: Page) => page.evaluate(() => document.body.innerText);

async function visit(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" }).catch(() => null);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
}

// Follow every link on every page, same site only. Files (/api/…) are collected, not opened.
async function crawl(page: Page, start: string[], max: number) {
  const seen = new Set<string>(), files = new Set<string>(), queue = [...start];
  while (queue.length && seen.size < max) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    await visit(page, path);
    const origin = new URL(page.url()).origin;
    for (const h of await page.$$eval("a[href]", (as) => as.map((a) => (a as HTMLAnchorElement).href))) {
      const u = new URL(h);
      if (u.origin !== origin) continue;
      const p = u.pathname + u.search;
      if (u.pathname.startsWith("/api/")) files.add(p);
      else if (!seen.has(p)) queue.push(p);
    }
  }
  return { pages: [...seen], files: [...files] };
}

test("lấy suốt web: mọi vai trò đi hết các trang chủ hệ thống thấy; không lỗi máy chủ, không lộ tên khách", async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  const trouble: string[] = [], leaks: string[] = [];

  // One order whose sender name is the secret.
  const ql = await session(browser, STAFF[0], []);
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill(PHONE);
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = new URL((await ql.getByTestId("customer-link").textContent())!.trim()).pathname;
  await ql.context().close();
  const customer = await session(browser, {  name: "khách chủ đơn" }, trouble);
  await openLink(customer, link, PHONE);
  orderCode = (await customer.getByTestId("order-code").textContent())!.trim();
  await declareOrder(customer, { senderName: MARK, senderPhone: PHONE, parcels: "2", weight: "4" });

  // Control: the owner must reach the pages and read the secret, or this detector proves nothing.
  const owner = await session(browser, { name: "chủ", email: "owner@demo.test" }, trouble);
  const map = await crawl(owner, ["/ops", `/ops/orders/${orderCode}`, "/"], 90);
  await visit(owner, `/ops/orders/${orderCode}`);
  expect(await text(owner), "chủ hệ thống phải đọc được tên người gửi (kiểm tra bộ dò)").toContain(MARK);
  for (const f of map.files) {
    const r = await owner.request.get(f, { maxRedirects: 0 }).catch(() => null);
    if (r && r.status() >= 500 && !f.startsWith("/api/auth/google/start")) trouble.push(`chủ: ${r.status()} GET ${f}`);
  }
  console.log(`[sweep] chủ hệ thống đi ${map.pages.length} trang, ${map.files.length} link tệp`);

  // Everyone else opens the same addresses, then walks their own links.
  await Promise.all(STAFF.map(async (w) => {
    const page = await session(browser, w, trouble);
    const own = await crawl(page, w.email ? ["/ops", "/partner"] : ["/", "/don-cua-toi", "/track"], 40);
    let opened = 0;
    for (const path of new Set([...map.pages, ...own.pages, `/print/c/order/${orderCode}`, `/track/${orderCode}`])) {
      await visit(page, path);
      const final = new URL(page.url()).pathname;
      if (final === path.split("?")[0]) opened++;
      if ((await text(page)).includes(MARK)) leaks.push(`${w.name} đọc được tên người gửi ở ${path}`);
      if (!w.email && /^\/(ops|partner|print)\b/.test(final)) leaks.push(`${w.name} mở được ${path}`);
    }
    for (const f of map.files) {
      const r = await page.request.get(f, { maxRedirects: 0 }).catch(() => null);
      if (!r) continue;
      if (r.status() >= 500 && !f.startsWith("/api/auth/google/start")) trouble.push(`${w.name}: ${r.status()} GET ${f}`);
      if (r.status() === 200 && !w.email) leaks.push(`${w.name} tải được ${f}`);
      if (r.status() === 200 && (await r.text().catch(() => "")).includes(MARK)) leaks.push(`${w.name} tải được tệp có tên người gửi: ${f}`);
    }
    console.log(`[sweep] ${w.name}: ở lại ${opened}/${map.pages.length + own.pages.length} trang`);
    await page.context().close();
  }));

  expect.soft(leaks, "lộ dữ liệu").toEqual([]);
  expect.soft([...new Set(trouble)], "lỗi máy chủ hoặc lỗi script").toEqual([]);
});

// Small seeded generator: the same QA_SEED repeats the same clicks.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

for (const [i, w] of ([STAFF[1], STAFF[0], STAFF[2], { name: "khách", customer: "khach-autoclick@e2e.test" }] as Who[]).entries()) {
  test(`autoclick: ${w.name} bấm bừa 150 lần, ứng dụng không sập`, async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const trouble: string[] = [], trail: string[] = [];
    const page = await session(browser, w, trouble);
    const home = w.email ? "/ops" : "/tao-don";
    const rand = rng(SEED + i);
    await visit(page, home);
    for (let n = 0; n < 150; n++) {
      const path = new URL(page.url()).pathname;
      if (path === "/login" || path.startsWith("/api/") || !(await page.locator("body").count())) await visit(page, home);
      const targets = page.locator('a[href^="/"]:not([href^="/api/"]), button:not([disabled]), [role="tab"], input[type="checkbox"], input[type="radio"], select').filter({ visible: true });
      const count = await targets.count();
      if (!count) { await visit(page, home); continue; }
      const el = targets.nth(Math.floor(rand() * count));
      const label = ((await el.innerText().catch(() => "")) || (await el.getAttribute("aria-label").catch(() => "")) || "").trim().slice(0, 40);
      if (/đăng xuất|sign out/i.test(label)) continue;
      trail.push(`${path} → ${label || (await el.evaluate((e) => e.tagName).catch(() => "?"))}`);
      const tag = await el.evaluate((e) => e.tagName).catch(() => "");
      if (tag === "SELECT") await el.selectOption({ index: Math.floor(rand() * 3) }).catch(() => {});
      else if (rand() < 0.15) await el.dblclick({ timeout: 1500, noWaitAfter: true }).catch(() => {});
      else await el.click({ timeout: 1500, noWaitAfter: true }).catch(() => {});
      await page.waitForTimeout(120);
      if (await page.getByText(/Application error|Internal Server Error/).count()) trouble.push(`${w.name}: trang lỗi sau ${trail.slice(-3).join(" | ")}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    if (trouble.length) console.log(`[autoclick] ${w.name}, seed ${SEED + i}, 12 bước cuối:\n  ${trail.slice(-12).join("\n  ")}`);
    expect([...new Set(trouble)], "lỗi khi bấm bừa").toEqual([]);
  });
}

test("thấy trạng thái: máy chủ chậm 1,5 giây thì nút bấm phải báo đang xử lý; bấm đúp chỉ tạo một thùng", async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const page = await session(browser, STAFF[1], []);
  const slow = async () => page.route("**/*", async (r) => {
    if (r.request().method() === "POST") await new Promise((s) => setTimeout(s, 1500));
    await r.continue().catch(() => {});
  });
  const silent: string[] = [];
  // Within 400 ms of the click something must say "working": a busy button or a spinner.
  const press = async (name: string | RegExp, where: string) => {
    await open(page, where);
    await slow();
    const b = page.getByRole("button", { name }).filter({ visible: true }).first();
    if (!(await b.count())) { silent.push(`${where}: không thấy nút ${name}`); await page.unroute("**/*"); return; }
    // Looked at from inside the page 300 ms after the click: while a form is loading a new page, Playwright's own
    // queries wait for that page and would report "nothing" (QA 17/12/2026).
    const seen = new Promise<boolean>((done) => {
      const h = (m: { text(): string }) => { if (m.text().startsWith("qa-busy:")) { page.off("console", h); done(m.text() === "qa-busy:yes"); } };
      page.on("console", h);
      setTimeout(() => done(false), 3000);
    });
    await page.evaluate(() => document.addEventListener("click", () => setTimeout(() => console.log(document.querySelector('[aria-busy="true"], .spinner, [role="progressbar"]') ? "qa-busy:yes" : "qa-busy:no"), 300), { capture: true, once: true }));
    await b.click({ noWaitAfter: true });
    const busy = await seen;
    if (!busy) silent.push(`${where}: bấm "${name}" rồi 0,4 giây không có dấu hiệu đang xử lý`);
    await page.waitForTimeout(2500); // the delayed POST and its answer; "networkidle" returns at once here
    await page.unroute("**/*");
  };
  await press("Gợi ý xếp thùng", "/ops/boxes");
  await press(/^Tìm|^Lọc/, "/ops/orders");
  await open(page, "/ops/orders");
  await openNewOrder(page);
  await page.getByLabel("SĐT người gửi").fill(`09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`);
  await slow();
  await page.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click({ noWaitAfter: true });
  if (!(await page.locator('[aria-busy="true"], .spinner').first().waitFor({ state: "visible", timeout: 400 }).then(() => true, () => false))) silent.push("/ops/orders: tạo đơn không báo đang xử lý");
  await page.waitForTimeout(2500);
  await page.unroute("**/*");

  // Moving between screens on a slow line: the new screen (or a placeholder) must show at once. The delay is on
  // before /ops loads, so the links' background pre-loading is slow too (a pre-loaded screen opens at once anyway).
  await page.route("**/*", async (r) => {
    if (r.request().method() === "GET" && /[?&]_rsc=/.test(r.request().url())) await new Promise((s) => setTimeout(s, 1500));
    await r.continue().catch(() => {});
  });
  for (const [name, re] of [["Đơn", /\/ops\/orders/], ["Thùng", /\/ops\/boxes/], ["Bàn giao", /\/ops\/handovers/]] as const) {
    await page.goto("/ops", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('html[data-hydrated="true"]');
    const link = page.getByRole("link", { name, exact: true }).filter({ visible: true }).first();
    if (!(await link.count())) { silent.push(`không thấy link ${name}`); continue; }
    await link.click({ noWaitAfter: true });
    const moved = await page.waitForURL(re, { timeout: 500 }).then(() => true, () => false);
    const placeholder = await page.locator('.skeleton, [aria-busy="true"], [role="progressbar"], .is-pending').first().isVisible().catch(() => false);
    if (!moved && !placeholder) silent.push(`chuyển sang trang ${name}: 0,5 giây đầu màn hình đứng yên, không có khung chờ`);
    await page.waitForURL(re, { timeout: 15_000 }).catch(() => {});
  }
  await page.unroute("**/*");

  // A fast double click on "create box" must leave one new box.
  await open(page, "/ops/boxes");
  const count = async () => { await open(page, "/ops/boxes"); return new Set(await page.locator('a[href^="/ops/boxes/01-"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")))).size; }; // the list has a card and a table row per box
  const before = await count();
  await page.getByRole("button", { name: "Tạo thùng mới" }).dblclick({ noWaitAfter: true });
  await page.waitForURL(/\/ops\/boxes\/01-/, { timeout: 15_000 }).catch(() => {});
  expect.soft((await count()) - before, "bấm đúp Tạo thùng mới").toBe(1);
  expect.soft(silent, "chỗ không báo trạng thái").toEqual([]);
});
