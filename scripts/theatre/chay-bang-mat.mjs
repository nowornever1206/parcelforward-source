// Hệ thống "chạy bằng mắt": mỗi vai một cửa sổ trình duyệt thật, xếp kín màn hình, chạy trọn một đơn nội địa
// từ lúc tạo tới lúc trả thu hộ cho khách. Một cửa sổ riêng là "Bảng đo của quản lý": đo thời gian từng
// bước, từng vai, từng lần gọi máy chủ. Cuối cùng ghi báo cáo HTML có ảnh chụp từng bước.
//
//   node scripts/theatre/chay-bang-mat.mjs [--base URL] [--cham 300] [--an] [--giu 20] [--man-hinh 1920x1080] [--ra thư-mục]
//
//   --base       địa chỉ app (mặc định bản demo Vercel)
//   --cham       mili-giây chờ giữa các thao tác, để mắt người theo kịp (mặc định 300; 0 = tốc độ thật)
//   --an         không mở cửa sổ (chỉ đo, ví dụ chạy trên máy chủ)
//   --giu        giữ các cửa sổ mở thêm bao nhiêu giây khi xong (mặc định 20)
//   --man-hinh   kích thước màn hình để xếp cửa sổ (mặc định 1920x1080)
//   --ra         thư mục ghi báo cáo (mặc định .claude/theatre/<thời-gian>)
//   --trinh-duyet  msedge | chrome | chromium (mặc định: msedge khi mở cửa sổ, chromium khi --an)
//
// Mật khẩu tài khoản demo: biến DEMO_PASSWORD, hoặc tệp .claude/vercel-demo.txt.
// Dữ liệu tạo ra là dữ liệu demo thật trên app (1 đơn, 1 thùng, 1 chuyến mỗi lần chạy).
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/* ---------------------------------------------------------------- options */
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
};
const BASE = String(opt("base", process.env.E2E_BASE_URL ?? "https://parcelforward-demo.vercel.app")).replace(/\/$/, "");
const SLOW = Number(opt("cham", 300));
const HEADLESS = opt("an", false) === true;
const HOLD = Number(opt("giu", 20));
const [SW, SH] = String(opt("man-hinh", "1920x1080")).split("x").map(Number);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT = String(opt("ra", join(".claude", "theatre", stamp)));
mkdirSync(join(OUT, "anh"), { recursive: true });

const PW = process.env.DEMO_PASSWORD ?? (existsSync(".claude/vercel-demo.txt") ? readFileSync(".claude/vercel-demo.txt", "utf8").trim() : "");
if (!PW) {
  console.error("Thiếu mật khẩu tài khoản demo: đặt DEMO_PASSWORD=... hoặc tạo .claude/vercel-demo.txt");
  process.exit(2);
}

/* ---------------------------------------------------------------- roles */
// Grid 4 x 2 on the screen; the last cell is the manager's measurement board.
const ROLES = [
  { key: "ql", label: "Quản lý ĐL01", email: "ql01@demo.test", color: "#1565c0" },
  { key: "khach", label: "Khách (không tài khoản)", email: null, color: "#2e7d32" },
  { key: "tx", label: "Tài xế ĐL01", email: "tx01@demo.test", color: "#ef6c00" },
  { key: "kho", label: "Kho ĐL01", email: "kho01@demo.test", color: "#6a1b9a" },
  { key: "chu", label: "Chủ hệ thống", email: "owner@demo.test", color: "#c62828" },
  { key: "xe", label: "Tài xế xe gom", email: "xegom@demo.test", color: "#00838f" },
  { key: "dt", label: "Đối tác trung chuyển", email: "doitac@demo.test", color: "#4e342e" },
];
const COLS = 4, ROWS = 2;
const CW = Math.floor(SW / COLS), CH = Math.floor((SH - 40) / ROWS);
const cell = (i) => ({ left: (i % COLS) * CW, top: Math.floor(i / COLS) * CH, width: CW, height: CH });

/* ---------------------------------------------------------------- state */
const state = { base: BASE, startedAt: Date.now(), current: "Khởi động", steps: [], calls: {}, done: false, failed: null, order: null };
for (const r of ROLES) state.calls[r.key] = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => (SLOW > 0 ? sleep(SLOW) : Promise.resolve());

// Visible windows use the browser already on the machine (Edge ships with Windows), so nothing to download.
const CHANNEL = String(opt("trinh-duyet", HEADLESS ? "chromium" : "msedge"));
const browser = await chromium.launch({ headless: HEADLESS, channel: CHANNEL === "chromium" ? undefined : CHANNEL, slowMo: SLOW > 0 ? Math.min(SLOW, 150) : 0 });

async function place(page, b) {
  if (HEADLESS) return;
  try {
    const s = await page.context().newCDPSession(page);
    const { windowId } = await s.send("Browser.getWindowForTarget");
    await s.send("Browser.setWindowBounds", { windowId, bounds: { ...b, windowState: "normal" } });
  } catch { /* window placement is cosmetic */ }
}

// Caption bar at the top of every role window: role name + current step. Survives page loads.
function captionScript({ label, color }) {
  const draw = () => {
    let d = document.getElementById("__vai");
    if (!d) {
      d = document.createElement("div");
      d.id = "__vai";
      d.style.cssText = `position:fixed;left:0;right:0;top:0;z-index:2147483647;background:${color};color:#fff;font:600 13px/1.35 system-ui,sans-serif;padding:6px 10px;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.3)`;
      document.documentElement.appendChild(d);
      if (document.body) document.body.style.paddingTop = "34px";
    }
    d.textContent = `${label} · ${sessionStorage.getItem("__buoc") || "chờ tới lượt"}`;
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", draw); else draw();
  addEventListener("__buoc", draw);
}

async function openRole(role, i) {
  const ctx = await browser.newContext({ viewport: HEADLESS ? { width: CW, height: CH - 80 } : null, locale: "vi-VN" });
  ctx.setDefaultTimeout(45_000);
  await ctx.addInitScript(captionScript, { label: role.label, color: role.color });
  const page = await ctx.newPage();
  await place(page, cell(i));
  // Every server call (button press = server action POST, uploads, API) is timed for the board.
  page.on("requestfinished", (req) => {
    const t = req.timing();
    // Only calls to the app itself: the browser (Edge especially) sends its own background traffic.
    if (new URL(req.url()).origin !== new URL(BASE).origin) return;
    const isCall = req.method() === "POST" || req.url().includes("/api/");
    if (!isCall || t.responseEnd < 0) return;
    state.calls[role.key].push({ ms: Math.round(t.responseEnd), url: new URL(req.url()).pathname });
  });
  role.page = page;
  return page;
}

async function caption(role, text) {
  await role.page.evaluate((t) => { sessionStorage.setItem("__buoc", t); dispatchEvent(new Event("__buoc")); }, text).catch(() => {});
}

/* ---------------------------------------------------------------- measurement board */
function summary() {
  return ROLES.map((r) => {
    const steps = state.steps.filter((s) => s.role === r.key && s.ms !== null);
    const calls = state.calls[r.key];
    const sorted = calls.map((c) => c.ms).sort((a, b) => a - b);
    return {
      key: r.key, label: r.label, color: r.color, steps: steps.length,
      ms: steps.reduce((a, s) => a + s.ms, 0),
      calls: calls.length,
      avg: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : 0,
      p95: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0,
      max: sorted.length ? sorted[sorted.length - 1] : 0,
    };
  });
}

function boardHtml(forReport = false) {
  const roleOf = Object.fromEntries(ROLES.map((r) => [r.key, r]));
  const sec = (ms) => (ms / 1000).toFixed(1) + "s";
  const sum = summary();
  const total = (state.doneAt ?? Date.now()) - state.startedAt;
  const slow = [...state.steps].filter((s) => s.ms !== null).sort((a, b) => b.ms - a.ms).slice(0, 3);
  const allCalls = Object.values(state.calls).flat().map((c) => c.ms).sort((a, b) => a - b);
  const p95 = allCalls.length ? allCalls[Math.min(allCalls.length - 1, Math.floor(allCalls.length * 0.95))] : 0;
  const status = state.failed ? `<b style="color:#c62828">DỪNG: ${esc(state.failed)}</b>` : state.done ? `<b style="color:#2e7d32">XONG</b>` : `Đang chạy: <b>${esc(state.current)}</b>`;
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Bảng đo của quản lý</title>
<style>
body{font:13px/1.4 system-ui,sans-serif;margin:0;padding:10px;background:#f6f7f9;color:#1d2433}
h1{font-size:16px;margin:0 0 4px} .muted{color:#667085} .tiles{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.tile{background:#fff;border-radius:8px;padding:6px 10px;box-shadow:0 1px 3px rgba(0,0,0,.08)} .tile b{font-size:18px;display:block}
table{border-collapse:collapse;width:100%;background:#fff;border-radius:8px;overflow:hidden;margin-top:8px}
td,th{padding:4px 6px;border-bottom:1px solid #eef0f3;text-align:left;vertical-align:top} th{background:#eef1f6;font-weight:600}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px} .num{text-align:right;white-space:nowrap}
.bar{height:6px;background:#1565c0;border-radius:3px} .err{color:#c62828} img{max-width:220px;border:1px solid #ddd;border-radius:4px}
</style></head><body>
<h1>Bảng đo của quản lý</h1>
<div class="muted">${esc(state.base)} · bắt đầu ${new Date(state.startedAt).toLocaleTimeString("vi-VN")}${state.order ? ` · đơn <b>${esc(state.order)}</b>` : ""}</div>
<div style="margin-top:6px">${status}</div>
<div class="tiles">
  <div class="tile">Tổng thời gian<b>${sec(total)}</b></div>
  <div class="tile">Bước đã xong<b>${state.steps.filter((s) => s.ok).length}/${state.steps.length}</b></div>
  <div class="tile">Lần gọi máy chủ<b>${allCalls.length}</b></div>
  <div class="tile">Máy chủ trả lời (95%)<b>${allCalls.length ? p95 + "ms" : "—"}</b></div>
</div>
<table><tr><th>Vai</th><th class="num">Bước</th><th class="num">Thời gian</th><th class="num">Gọi máy chủ</th><th class="num">TB</th><th class="num">95%</th><th class="num">Chậm nhất</th></tr>
${sum.map((r) => `<tr><td><span class="dot" style="background:${r.color}"></span>${esc(r.label)}</td><td class="num">${r.steps}</td><td class="num">${sec(r.ms)}</td><td class="num">${r.calls}</td><td class="num">${r.avg}ms</td><td class="num">${r.p95}ms</td><td class="num">${r.max}ms</td></tr>`).join("")}
</table>
${slow.length ? `<p class="muted" style="margin:8px 0 0">Chậm nhất: ${slow.map((s) => `${esc(roleOf[s.role].label)} – ${esc(s.title)} (${sec(s.ms)})`).join(" · ")}</p>` : ""}
<table><tr><th>#</th><th>Vai</th><th>Bước</th><th class="num">Thời gian</th><th></th>${forReport ? "<th>Ảnh</th>" : ""}</tr>
${state.steps.map((s, i) => {
  const max = Math.max(1, ...state.steps.map((x) => x.ms ?? 0));
  return `<tr><td>${i + 1}</td><td><span class="dot" style="background:${roleOf[s.role].color}"></span>${esc(roleOf[s.role].label)}</td>
<td>${esc(s.title)}${s.error ? `<div class="err">${esc(s.error)}</div>` : ""}${s.note ? `<div class="muted">${esc(s.note)}</div>` : ""}</td>
<td class="num">${s.ms === null ? "…" : sec(s.ms)}</td><td style="width:90px">${s.ms === null ? "" : `<div class="bar" style="width:${Math.max(3, Math.round((s.ms / max) * 90))}px;background:${s.ok === false ? "#c62828" : roleOf[s.role].color}"></div>`}</td>
${forReport ? `<td>${s.shot ? `<a href="${s.shot}"><img src="${s.shot}" loading="lazy"></a>` : ""}</td>` : ""}</tr>`;
}).join("")}
</table>
<script>${forReport ? "" : "scrollTo(0, document.body.scrollHeight)"}</script>
</body></html>`;
}
function esc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }

let board = null;
async function renderBoard() {
  if (!board) return;
  await board.setContent(boardHtml(false)).catch(() => {});
}

/* ---------------------------------------------------------------- steps */
let shotNo = 0;
async function step(role, title, fn, note) {
  const rec = { role: role.key, title, note, start: Date.now(), ms: null, ok: null };
  state.steps.push(rec);
  state.current = `${role.label}: ${title}`;
  console.log(`▶ ${state.current}`);
  await caption(role, title);
  await renderBoard();
  try {
    await fn(role.page);
    rec.ok = true;
  } catch (err) {
    rec.ok = false;
    rec.error = (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 240);
    throw err;
  } finally {
    rec.ms = Date.now() - rec.start;
    const file = `anh/${String(++shotNo).padStart(2, "0")}-${role.key}.jpg`;
    await role.page.screenshot({ path: join(OUT, file), type: "jpeg", quality: 60 }).then(() => { rec.shot = file; }).catch(() => {});
    await renderBoard();
    await pause();
  }
}

// Small helpers on top of Playwright, written to wait like a person would (no fixed sleeps).
const ready = (p) => p.waitForSelector('html[data-hydrated="true"]', { timeout: 45_000 }).catch(() => {});
async function go(p, path) { await p.goto(path.startsWith("http") ? path : BASE + path); await ready(p); }
async function see(locator, text) { await (text ? locator.filter({ hasText: text }) : locator).first().waitFor({ state: "visible" }); }
async function scan(p, label, code) { const b = p.getByLabel(label); await b.fill(code); await b.press("Enter"); }
const jpeg = (name) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(`anh-demo-${name}-${Math.random()}`) });

async function login(role) {
  const p = role.page;
  await go(p, "/login");
  await p.getByLabel("Email").fill(role.email);
  await p.getByLabel("Mật khẩu").fill(PW);
  await p.getByRole("button", { name: "Đăng nhập" }).click();
  await p.waitForURL(/\/(ops|partner|admin|wh)$/);
}

/* ---------------------------------------------------------------- run */
const R = Object.fromEntries(ROLES.map((r) => [r.key, r]));
let exitCode = 0;
try {
  // Board in the last grid cell.
  if (!HEADLESS) {
    const bctx = await browser.newContext({ viewport: null });
    board = await bctx.newPage();
    await place(board, cell(7));
    await renderBoard();
  }
  for (const [i, r] of ROLES.entries()) await openRole(r, i);

  // Sign every staff role in (the customer has no account).
  for (const r of ROLES.filter((x) => x.email)) await step(r, "Đăng nhập", () => login(r));

  let link = "", code = "", pin = "", parcels = [], boxCode = "", ext = "", trip = "", hoId = "", loadId = "";
  const senderPhone = `09${String(Date.now()).slice(-8)}`;

  await step(R.ql, "Tạo đơn, lấy link khai báo cho khách", async (p) => {
    await go(p, "/ops/orders");
    await p.getByLabel("SĐT người gửi").fill(senderPhone);
    await p.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
    await see(p.getByTestId("customer-link"));
    link = (await p.getByTestId("customer-link").textContent()).trim();
  });

  await step(R.khach, "Mở link, khai báo 2 kiện, chụp ảnh, gửi", async (p) => {
    await go(p, new URL(link).pathname);
    code = (await p.getByTestId("order-code").textContent()).trim();
    state.order = code;
    await p.getByLabel("Số kiện").fill("2");
    await p.getByLabel("Tổng cân nặng tự cân (kg)").fill("6");
    await p.getByLabel("Món 1: tên hàng").fill("Áo khoác");
    await p.getByLabel("Số lượng").first().fill("2");
    await p.getByRole("button", { name: "Thêm món" }).click();
    await p.getByLabel("Món 2: tên hàng").fill("Giày");
    await p.getByLabel("Họ tên người gửi").fill("Nguyễn Văn Gửi");
    await p.getByLabel("Địa chỉ lấy hàng").fill("12 Phố Huế, Hà Nội");
    await p.getByLabel("Họ tên người nhận").fill("Trần Thị Nhận");
    await p.getByLabel("SĐT người nhận").fill("0909123456");
    await p.getByLabel("Tỉnh/thành", { exact: true }).fill("TP. Hồ Chí Minh");
    await p.getByLabel("Địa chỉ nhận").fill("34 Lê Lợi, Quận 1");
    await p.getByLabel("Tiền thu hộ (VND, 0 nếu không)").fill("500000");
    await p.getByLabel(/Tôi cam kết/).check();
    await p.getByLabel(/Tôi đồng ý/).check();
    await p.getByTestId("declare-photo").setInputFiles(jpeg("goi-hang.jpg"));
    await see(p.getByText(/Đã tải 1 ảnh/));
    await p.getByRole("button", { name: "Gửi khai báo" }).click();
    await see(p.getByTestId("customer-status"), "Khách đã khai");
  }, "Khách khai 3 món (2 áo + 1 giày) — kho sẽ đếm được 2: cố ý để thấy app chặn khi lệch");

  await step(R.ql, "Báo giá 120.000 ₫", async (p) => {
    await go(p, `/ops/orders/${code}`);
    await p.getByLabel("Cước báo giá (VND)").fill("120000");
    await p.getByRole("button", { name: "Gửi báo giá" }).click();
    await see(p.getByText("Đã gửi báo giá. Chờ khách xác nhận trên link."));
  });

  await step(R.khach, "Đồng ý báo giá + điều khoản, nhận mã PIN", async (p) => {
    await p.reload(); await ready(p);
    await see(p.getByTestId("quote-fee"), "120.000");
    await p.getByLabel(/điều khoản dịch vụ/).check();
    await p.getByRole("button", { name: "Đồng ý báo giá" }).click();
    await see(p.getByText("Bạn đã đồng ý báo giá"));
    pin = (await p.getByTestId("pickup-pin").textContent()).trim();
    parcels = (await p.getByTestId("customer-parcels").locator("li").allTextContents()).map((s) => s.trim());
  });

  await step(R.tx, "Quét QR của khách + 2 tem kiện, nhận hàng", async (p) => {
    await go(p, "/ops/scan");
    await scan(p, "Mã cần quét", `PK:${code}:${pin}`);
    await p.waitForURL(new RegExp(`/ops/pickup/${code}`)); await ready(p);
    for (const c of parcels) await scan(p, "Quét tem kiện", c);
    await p.getByRole("button", { name: "Xác nhận đã nhận đủ 2 kiện" }).click();
    await p.waitForURL(/\/ops$/);
  });

  await step(R.tx, "Lập phiếu bàn giao hàng về kho", async (p) => {
    await go(p, "/ops/handovers/new");
    for (const label of await p.locator("label.check").all()) {
      const input = label.locator("input[type=checkbox]");
      if (await input.isDisabled()) continue;
      if ((await label.innerText()).includes(code)) await input.check(); else await input.uncheck();
    }
    await p.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
    await p.waitForURL(/\/ops\/handovers\/\d+$/);
    hoId = p.url().split("/").pop();
  });

  await step(R.kho, "Quét nhận 2 kiện từ tài xế, xác nhận", async (p) => {
    await go(p, `/ops/handovers/${hoId}`);
    for (const c of parcels) { await scan(p, "Mã cần nhận", c); await see(p.getByText(`Đã nhận ${c}`)); }
    await p.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await see(p.getByTestId("handover-status"), "Đã xác nhận");
  });

  await step(R.kho, "Kiểm mù: đếm 2 món, chụp ảnh → app CHẶN đơn vì lệch", async (p) => {
    await go(p, `/ops/orders/${code}`);
    await p.getByRole("button", { name: "Bắt đầu kiểm" }).click();
    await see(p.getByText(/Đang kiểm mù/));
    await p.getByLabel("Số kiện đếm được").fill("2");
    await p.getByLabel("Số món đếm được").fill("2");
    await p.getByLabel("Cân thực (kg)").fill("6");
    await p.getByTestId("inspect-photo").setInputFiles(jpeg("kiem.jpg"));
    await see(p.getByTestId("inspect-count"), "Đã chụp 1 ảnh kiểm");
    await p.getByRole("button", { name: "Lưu kết quả kiểm" }).click();
    await see(p.getByTestId("order-status"), "Bị chặn");
  });

  await step(R.ql, "Nhận thông báo đơn bị chặn, gỡ chặn có lý do", async (p) => {
    await go(p, "/ops");
    await see(p.getByTestId("notifications"), `Đơn ${code} bị chặn`);
    await go(p, `/ops/orders/${code}`);
    await p.getByLabel("Lý do (bắt buộc)").first().fill("Khách xác nhận chỉ gửi 2 món");
    await p.getByRole("button", { name: "Gỡ chặn" }).click();
    await see(p.getByTestId("order-status"), "Đã kiểm");
  });

  await step(R.kho, "Tạo thùng, bỏ đơn vào, cân đo, niêm phong có ảnh", async (p) => {
    await go(p, "/ops/boxes");
    await p.getByRole("button", { name: "Tạo thùng mới" }).click();
    await p.waitForURL(/\/ops\/boxes\/01-/); await ready(p);
    boxCode = (await p.getByTestId("box-code").textContent()).trim();
    ext = (await p.getByTestId("box-ext").textContent()).trim();
    await p.getByLabel("Số kiện bỏ vào").fill("2");
    await scan(p, "Mã đơn hoặc tem kiện", code);
    await see(p.getByTestId("box-items"), code);
    await p.getByLabel("Cân (kg)").fill("7");
    await p.getByLabel("Dài (cm)").fill("50");
    await p.getByLabel("Rộng (cm)").fill("40");
    await p.getByLabel("Cao (cm)").fill("30");
    await p.getByRole("button", { name: "Lưu cân đo" }).click();
    await see(p.getByText("Đã lưu cân đo."));
    await p.getByLabel("Số niêm phong (seal)").fill("SEAL-77");
    await p.getByTestId("seal-photo").setInputFiles(jpeg("seal.jpg"));
    await see(p.getByText("Đã tải ảnh"));
    await p.getByRole("button", { name: "Niêm phong thùng" }).click();
    await see(p.getByTestId("box-status"), "Đã niêm phong");
  });

  await step(R.chu, "Tạo chuyến gom (xe gom → đối tác)", async (p) => {
    await go(p, "/ops/trips");
    await p.getByLabel("Tài xế xe gom").selectOption({ label: "Tài xế xe gom" });
    await p.getByLabel("Đơn vị trung chuyển").selectOption({ label: "Đối tác trung chuyển" });
    await p.getByRole("button", { name: "Tạo chuyến" }).click();
    await p.waitForURL(/\/ops\/trips\/TR-/);
    trip = p.url().split("/").pop();
  });

  await step(R.kho, "Lập phiếu bàn giao thùng lên xe gom", async (p) => {
    await go(p, "/ops/handovers/new");
    await p.getByLabel("Chuyến gom").selectOption(trip);
    await p.getByLabel(new RegExp(boxCode)).check();
    await p.getByRole("button", { name: /Tạo phiếu bàn giao/ }).click();
    await p.waitForURL(/\/ops\/handovers\/\d+$/);
    loadId = p.url().split("/").pop();
  });

  await step(R.xe, "Quét nhận thùng lên xe, xác nhận", async (p) => {
    await go(p, `/ops/handovers/${loadId}`);
    await scan(p, "Mã cần nhận", ext);
    await see(p.getByText(`Đã nhận ${ext}`));
    await p.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await see(p.getByTestId("handover-status"), "Đã xác nhận");
  });

  await step(R.xe, "Lập phiếu bàn giao cho đối tác trung chuyển", async (p) => {
    await go(p, "/ops/handovers/new");
    await p.getByLabel("Loại bàn giao").selectOption("trip_partner");
    await p.getByLabel("Chuyến gom").selectOption(trip);
    await p.getByRole("button", { name: "Tạo phiếu bàn giao (1 mục)" }).click();
    await p.waitForURL(/\/ops\/handovers\/\d+$/);
  });

  await step(R.dt, "Nhận thùng: kiểm số niêm phong + chụp ảnh, xác nhận", async (p) => {
    await go(p, `/partner/trips/${trip}`);
    await scan(p, "Mã cần nhận", ext);
    await p.getByLabel("Số niêm phong trên thùng").fill("SEAL-77");
    await p.getByTestId("arrival-photo").setInputFiles(jpeg("arrival.jpg"));
    await see(p.getByText("Đã tải ảnh"));
    await p.getByRole("button", { name: "Nhận thùng này" }).click();
    await see(p.getByText(`Đã nhận thùng ${ext}`));
    await p.getByRole("button", { name: "Xác nhận bàn giao" }).click();
    await see(p.getByTestId("partner-shipments"), "Trần Thị Nhận");
  });

  await step(R.dt, "Kiểm tra bảo vệ: đối tác không thấy người gửi, không vào được khu nội bộ", async (p) => {
    const html = await p.content();
    const leaked = ["Nguyễn Văn Gửi", senderPhone, "Phố Huế", "Đại lý 01", boxCode].filter((s) => html.includes(s));
    if (leaked.length) throw new Error(`Trang đối tác lộ: ${leaked.join(", ")}`);
    await p.goto(`${BASE}/ops/orders/${code}`);
    await p.waitForURL(/\/partner$/);
  }, "Trang đối tác không có tên/SĐT người gửi, tên đại lý, mã thùng nội bộ; mở trang nội bộ bị đẩy về /partner");

  await step(R.dt, "Giao người nhận, thu hộ 500.000 ₫", async (p) => {
    await go(p, `/partner/trips/${trip}`);
    const item = p.getByTestId("partner-shipments").locator("li", { hasText: code });
    await item.getByRole("button", { name: "Đã giao người nhận" }).click();
    await item.getByRole("button", { name: "Đã giao người nhận" }).waitFor({ state: "detached" });
    await see(item.locator(".badge"), "Đã giao");
  });

  await step(R.chu, "Ghi thu hộ: đối tác → chủ → đại lý", async (p) => {
    await go(p, "/ops/ledger");
    const card = p.locator(".card", { hasText: "Thu hộ: ghi chuyển tiền" });
    for (const stage of ["remitted_to_owner", "paid_to_agency"]) {
      await card.getByLabel("Đơn").selectOption(code);
      await card.getByLabel("Chặng").selectOption(stage);
      await card.getByLabel("Số tiền (VND)").fill("500000");
      await card.getByRole("button", { name: "Ghi chuyển" }).click();
      // Done when the screen confirms and clears the amount (the notice itself stays on screen).
      await see(p.getByText("Đã ghi chuyển thu hộ."));
      await p.waitForFunction((el) => el instanceof HTMLInputElement && el.value === "", await card.getByLabel("Số tiền (VND)").elementHandle());
    }
  });

  await step(R.ql, "Ghi đã trả thu hộ cho khách, xem chuỗi người giữ hàng", async (p) => {
    await go(p, `/ops/orders/${code}`);
    await p.getByLabel("Số tiền trả khách (VND)").fill("500000");
    await p.getByRole("button", { name: "Ghi đã trả khách" }).click();
    await see(p.getByText("Đã ghi trả thu hộ cho khách."));
    await see(p.getByTestId("order-status"), "Đã giao người nhận");
    const chain = p.getByTestId("custody-chain");
    await chain.locator("summary").click();
    await chain.scrollIntoViewIfNeeded();
  }, "Chuỗi người giữ hàng: Khách → Tài xế → Kho → Xe gom → Đối tác, mỗi lần đổi tay một dòng");

  await step(R.khach, "Tra cứu lại trên link: thấy đã giao", async (p) => {
    await p.reload(); await ready(p);
    await see(p.getByTestId("customer-status"), "Đã giao");
  });

  state.done = true;
} catch (err) {
  state.failed = state.current;
  exitCode = 1;
  console.error(`✖ Dừng ở bước "${state.current}": ${(err instanceof Error ? err.message : String(err)).split("\n")[0]}`);
} finally {
  state.doneAt = Date.now();
  await renderBoard();
  writeFileSync(join(OUT, "bao-cao.html"), boardHtml(true));
  writeFileSync(join(OUT, "ket-qua.json"), JSON.stringify({ ...state, summary: summary() }, null, 2));
  const total = ((state.doneAt - state.startedAt) / 1000).toFixed(1);
  console.log(`\n${state.done ? "XONG" : "DỪNG"} sau ${total}s · ${state.steps.filter((s) => s.ok).length}/${state.steps.length} bước · đơn ${state.order ?? "—"}`);
  for (const r of summary()) console.log(`  ${r.label.padEnd(24)} ${String(r.steps).padStart(2)} bước  ${(r.ms / 1000).toFixed(1).padStart(6)}s  máy chủ: ${r.calls} lần, TB ${r.avg}ms, chậm nhất ${r.max}ms`);
  console.log(`Báo cáo: ${join(OUT, "bao-cao.html")}`);
  if (!HEADLESS && HOLD > 0) await sleep(HOLD * 1000);
  await browser.close();
  process.exit(exitCode);
}
