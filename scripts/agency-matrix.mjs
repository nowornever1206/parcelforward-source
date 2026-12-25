// Cross-agency access bot. Signs in as one account of each agency (and the partner), crawls every page and
// GET API link each one can reach, then asks for every URL that only agency A reached as agency B, the partner
// and a signed-out visitor. A 200 that still shows A's identifier is reported as a possible leak.
//
// Run ONLY against a throw-away test server seeded with the test-only demo accounts (never production):
//   BASE=http://localhost:3200 DEMO_PASSWORD=... OTP_DIR=.data/zap/otp node scripts/agency-matrix.mjs
// GET only: server actions (POST) are not covered here; tests/integration covers those with RLS.
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3200";
const PASS = process.env.DEMO_PASSWORD;
const SEED_SECRET = process.env.TOTP_SECRET ?? "KRSXG5CTMVRXEZLUMUZDAMRWGE2DAMBQ"; // test-only (tests/e2e/env.ts)
const OTP_DIR = process.env.OTP_DIR ?? ".data/e2e/otp";
const MAX_URLS = Number(process.env.MAX_URLS ?? 400);
if (!PASS) throw new Error("Set DEMO_PASSWORD (the test-only demo password of the throw-away server).");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE)) throw new Error("BASE must be a local test server.");

const AGENCIES = { "01": ["ql01@demo.test", "kho01@demo.test", "tx01@demo.test"], "02": ["ql02@demo.test", "kho02@demo.test", "tx02@demo.test"] };
const OUTSIDERS = ["doitac@demo.test"];
const CONTROL = "owner@demo.test"; // sees every agency: the check must fire for it, or the detector is broken
// Pages that tell the visitor "not found / not yours" (status 200 with no data is fine).
const DENIED = /Không tìm thấy|không thuộc đại lý|không có quyền|Đăng nhập|Bạn không có quyền/i;
const SKIP = /\/(logout|login)(\?|$)|\/_next\/|\.(js|css|woff2?|png|svg|ico|webmanifest)(\?|$)/;

export function totp(secret, step) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/=+$/, "")].map((c) => A.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

// The server refuses a 30 s step this account already used (the E2E helper records them in OTP_DIR).
const otpFile = (email, ext) => join(OTP_DIR, `${email.replace(/[^a-z0-9.@-]/g, "_")}.${ext}`);
async function freshCode(email) {
  const secret = existsSync(otpFile(email, "secret")) ? readFileSync(otpFile(email, "secret"), "utf8").trim() : SEED_SECRET;
  const last = existsSync(otpFile(email, "step")) ? Number(readFileSync(otpFile(email, "step"), "utf8")) : -1;
  let step = Math.floor(Date.now() / 30000);
  if (step <= last) {
    await new Promise((r) => setTimeout(r, (last + 1) * 30000 - Date.now() + 300));
    step = last + 1;
  }
  mkdirSync(OTP_DIR, { recursive: true });
  writeFileSync(otpFile(email, "step"), String(step));
  return totp(secret, step);
}

async function signIn(browser, email) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.waitForSelector('html[data-hydrated="true"]');
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(PASS);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  const home = /\/(ops|partner)(\/password)?$/;
  const otp = page.locator("#login-otp");
  await Promise.race([page.waitForURL(home, { timeout: 60_000 }), otp.waitFor({ timeout: 60_000 })]);
  if (await otp.isVisible()) {
    await otp.fill(await freshCode(email));
    await page.getByRole("button", { name: "Đăng nhập" }).click();
    await page.waitForURL(home, { timeout: 60_000 });
  }
  const cookie = (await ctx.cookies()).find((c) => c.name === "pf_session")?.value;
  const start = new URL(page.url()).pathname;
  await ctx.close();
  if (!cookie) throw new Error(`no session for ${email}`);
  return { email, cookie, start };
}

const get = (url, cookie) =>
  fetch(BASE + url, { headers: cookie ? { cookie: `pf_session=${cookie}` } : {}, redirect: "manual" }).then(async (r) => ({
    status: r.status,
    location: r.headers.get("location") ?? "",
    body: /text|json/.test(r.headers.get("content-type") ?? "") ? await r.text() : "",
  }));

// Breadth-first over same-site links (href/src attributes) in what the server renders.
async function crawl(who) {
  const seen = new Set([who.start]);
  const queue = [who.start];
  while (queue.length && seen.size < MAX_URLS) {
    const res = await get(queue.shift(), who.cookie);
    for (const m of res.body.matchAll(/(?:href|src)="(\/[^"#]*)"/g)) {
      const u = m[1].replace(/&amp;/g, "&");
      if (SKIP.test(u) || seen.has(u)) continue;
      seen.add(u);
      queue.push(u);
    }
  }
  return seen;
}

// The identifiers in a URL: path segments and query values with a digit in them (order, box, trip codes, ids).
const idsOf = (url) => {
  const u = new URL(url, BASE);
  return [...u.pathname.split("/"), ...u.searchParams.values()].map(decodeURIComponent).filter((s) => /\d/.test(s) && s.length >= 3);
};

// What the visitor sees: Next echoes URL params inside <script> payloads, so only visible text counts as a leak.
// A streamed NEXT_REDIRECT (to /login or home) is a refusal even though the status line already said 200.
const shown = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");

const browser = await chromium.launch();
const who = {};
for (const email of [...Object.values(AGENCIES).flat(), ...OUTSIDERS, CONTROL]) who[email] = await signIn(browser, email);
await browser.close();

const reach = {};
for (const [code, emails] of Object.entries(AGENCIES)) {
  reach[code] = new Set();
  for (const e of emails) for (const u of await crawl(who[e])) reach[code].add(u);
  console.log(`agency ${code}: ${reach[code].size} URLs reached`);
}
// URLS_OUT=file: every URL reached, one per line (seed list for a scanner such as ZAP, which cannot crawl these pages).
if (process.env.URLS_OUT) {
  const all = new Set([...Object.values(reach).flatMap((s) => [...s]), ...(await crawl(who[CONTROL]))]);
  writeFileSync(process.env.URLS_OUT, [...all].join("\n") + "\n");
}
// What an outsider reaches through its own screens is its own (the partner's arrival seal photo of a box).
const outsiderReach = {};
for (const e of OUTSIDERS) outsiderReach[e] = await crawl(who[e]);

// The page opened with A's data: 200, no streamed redirect, an identifier in the visible text, no refusal text.
// An empty text body on 200 is a file (photo, video, PDF): opened.
const opens = (r, ids) =>
  r.status === 200 && (r.body === "" || (!r.body.includes("NEXT_REDIRECT") && ids.some((id) => shown(r.body).includes(id)) && !DENIED.test(shown(r.body))));

const findings = [];
let checked = 0;
let controlHits = 0;
for (const [own, urls] of Object.entries(reach)) {
  const others = Object.entries(AGENCIES).filter(([c]) => c !== own).flatMap(([, e]) => e);
  // Only URLs the other agency never reached itself: shared pages (lists, settings) are not a leak.
  const mine = [...urls].filter((u) => idsOf(u).length && !Object.entries(reach).some(([c, s]) => c !== own && s.has(u)));
  for (const url of mine) {
    const ids = idsOf(url);
    for (const email of [...others, ...OUTSIDERS, null]) {
      if (outsiderReach[email]?.has(url)) continue;
      checked++;
      const r = await get(url, email && who[email].cookie);
      if (opens(r, ids)) findings.push({ url, owner: own, as: email ?? "(signed out)", status: r.status, ids });
    }
    if (opens(await get(url, who[CONTROL].cookie), ids)) controlHits++;
  }
}

console.log(`checked ${checked} requests; the owner (allowed everywhere) opened ${controlHits} of the URLs`);
if (!controlHits) {
  console.log("DETECTOR BROKEN: the owner opened nothing, so 'no leak' would mean nothing.");
  process.exit(2);
}
// The partner may open a photo it took itself (arrival seal, delivery: src/server/c/media.ts mediaForViewer), and its
// screens never link back to it, so its own crawl cannot tell. Listed for a look, not counted as a leak.
const ownUpload = (f) => OUTSIDERS.includes(f.as) && f.url.startsWith("/api/c-media/");
const leaks = findings.filter((f) => !ownUpload(f));
for (const f of findings.filter(ownUpload)) console.log(`NOTE: ${f.as} opened ${f.url} (agency ${f.owner}): fine only if it uploaded that file itself.`);
if (!leaks.length) console.log("OK: no URL of one agency opened for another agency, the partner or a signed-out visitor.");
for (const f of leaks) console.log(`POSSIBLE LEAK: agency ${f.owner} URL ${f.url} opened as ${f.as} (${f.status}), shows ${f.ids.join(", ")}`);
process.exitCode = leaks.length ? 1 : 0;
