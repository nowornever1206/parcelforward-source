// Page speed as a browser sees it, on the Docker test stack: first byte, first paint, largest paint (LCP), layout
// shift (CLS), page weight and how many elements the screen holds. One page at a time, cold cache, then warm.
//   node docker/load/vitals.mjs https://localhost:8443 <cookies.json from login.mjs> [slow]
// "slow" adds a phone-on-4G line (150 ms delay, 1.6 Mbit/s down) and a 4x slower processor.
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const [base, cookieFile, mode] = process.argv.slice(2);
const users = JSON.parse(readFileSync(cookieFile, "utf8"));
const browser = await chromium.launch();
console.log("ai | trang | lần | byte đầu ms | vẽ đầu ms | LCP ms | CLS | tải KB | số yêu cầu | số phần tử | xong ms");
for (const u of users) {
  for (const path of u.paths.filter((p) => !p.startsWith("/api/"))) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: mode === "slow" ? { width: 390, height: 844 } : { width: 1366, height: 768 } });
    if (u.cookie) await ctx.addCookies(u.cookie.split("; ").map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: base })));
    const page = await ctx.newPage();
    if (mode === "slow") {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    }
    await page.addInitScript(() => {
      window.__v = { lcp: 0, cls: 0 };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__v.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__v.cls += e.value; }).observe({ type: "layout-shift", buffered: true });
    });
    for (const round of ["lạnh", "ấm"]) {
      const t0 = Date.now();
      await page.goto(base + path, { waitUntil: "load", timeout: 90_000 }).catch(() => null);
      await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
      const done = Date.now() - t0;
      const m = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0];
        const fcp = performance.getEntriesByName("first-contentful-paint")[0];
        const res = performance.getEntriesByType("resource");
        return {
          ttfb: Math.round(n.responseStart), fcp: fcp ? Math.round(fcp.startTime) : -1, lcp: Math.round(window.__v.lcp), cls: window.__v.cls.toFixed(3),
          kb: Math.round((n.transferSize + res.reduce((s, r) => s + (r.transferSize || 0), 0)) / 1024), req: res.length + 1, nodes: document.getElementsByTagName("*").length,
        };
      }).catch(() => null);
      console.log(m ? `${u.name} | ${path} | ${round} | ${m.ttfb} | ${m.fcp} | ${m.lcp} | ${m.cls} | ${m.kb} | ${m.req} | ${m.nodes} | ${done}` : `${u.name} | ${path} | ${round} | không đo được`);
    }
    await ctx.close();
  }
}
await browser.close();
