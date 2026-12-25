import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open } from "./helpers";
import { enrolTotp, nextOtp } from "./totp";

// Unit 10a: mandatory two-step sign-in, step-up before account changes, the owner's audit screen, CSP with a nonce.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "security screens: Chromium + iPhone Safari");

async function as(browser: Browser, email: string, password = DEMO_PASSWORD): Promise<Page> {
  const page = await (await browser.newContext({ ...test.info().project.use })).newPage();
  await login(page, { email, password });
  return page;
}

test("pages carry a nonce CSP and run without CSP violations (login, scan with camera page, print)", async ({ browser }) => {
  const page = await as(browser, "kho01@demo.test");
  const violations: string[] = [];
  page.on("console", (m) => { if (/Content Security Policy|Refused to/.test(m.text())) violations.push(m.text()); });
  const res = await page.goto("/ops/scan");
  const csp = res!.headers()["content-security-policy"] ?? "";
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(csp).toContain("frame-ancestors 'none'");
  await page.waitForSelector('html[data-hydrated="true"]');
  await open(page, "/print/c/sheet");
  await open(page, "/login");
  // Unit 10b: the service worker (public/sw.js, registered by PwaInstallBar) is allowed by worker-src 'self'.
  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    return reg.scope;
  });
  expect(sw).toMatch(/\/$/);
  expect(violations).toEqual([]);
});
