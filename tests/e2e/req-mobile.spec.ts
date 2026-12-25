import { expect, test, type Browser, type Page } from "@playwright/test";
import { declareOrder } from "./declare";
import { DEMO_PASSWORD } from "./env";
import { login, open, openLink, openNewOrder } from "./helpers";
import { quoteAndAccept } from "./quote";

// A3: every consolidation screen fits a 360×800 Android phone: no sideways scrolling and
// buttons/inputs big enough to tap (≥44px tall). Android Chrome only.
test.skip(() => test.info().project.name !== "android-chrome","phone layout check: android-chrome project");
test.use({ viewport: { width: 360, height: 800 } });

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use, viewport: { width: 360, height: 800 } });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

type Problem = { url: string; issue: string };

async function audit(page: Page, url: string, problems: Problem[]) {
  await open(page, url);
  const r = await page.evaluate(() => {
    const doc = document.documentElement;
    const out = (el: Element | null) => !!el && el.getBoundingClientRect().right > doc.clientWidth + 1;
    // Report the outermost element that sticks out (its parent still fits): that is the one to fix.
    const wide = [...document.body.querySelectorAll<HTMLElement>("*")]
      .filter((el) => out(el) && !out(el.parentElement) && el.offsetParent !== null)
      .slice(0, 3)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} in ${el.parentElement?.tagName.toLowerCase()}.${el.parentElement?.className}`);
    const small = [...document.querySelectorAll<HTMLElement>("button, a.btn, input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea")]
      .filter((el) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && b.height < 44;
      })
      .slice(0, 3)
      .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute("aria-label") || el.getAttribute("name") || "").trim().slice(0, 30)}" ${Math.round(el.getBoundingClientRect().height)}px`);
    return { scroll: doc.scrollWidth, client: doc.clientWidth, wide, small };
  });
  if (r.scroll > r.client + 1) problems.push({ url, issue: `overflow ${r.scroll}>${r.client}: ${r.wide.join(", ")}` });
  if (r.small.length) problems.push({ url, issue: `small tap targets: ${r.small.join("; ")}` });
}

test("consolidation screens fit a 360px phone", async ({ browser, page: customer }) => {
  test.setTimeout(240_000);
  const problems: Problem[] = [];

  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912000111");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = (await ql.getByTestId("customer-link").textContent())!.trim();
  await openLink(customer, new URL(link).pathname, "0912000111");
  await audit(customer, new URL(link).pathname, problems);
  const code = (await customer.getByTestId("order-code").textContent())!.trim();

  // Declare so the driver can open the pickup screen with the customer's QR.
  await declareOrder(customer);
  await expect(customer.getByTestId("customer-status")).toContainText("Khách đã khai");
  const pin = await quoteAndAccept(ql, customer, code);

  await open(ql, "/ops/boxes");
  await ql.getByRole("button", { name: "Tạo thùng mới" }).click();
  await ql.waitForURL(/\/ops\/boxes\/[^/]+$/);
  const box = ql.url().split("/").pop()!;
  const ext = (await ql.getByTestId("box-ext").textContent())!.trim();

  // A6: A4 sheet and large on-screen label carry only the code (+QR), no route/agency/receiver.
  for (const url of [`/print/c/sheet?box=${box}&copies=3`, `/print/c/show?box=${box}`]) {
    await audit(ql, url, problems);
    const codes = await ql.getByTestId("label-code").allTextContents();
    expect(codes.length).toBe(url.includes("sheet") ? 3 : 1);
    expect(codes.every((c) => c.trim() === ext)).toBe(true);
    await expect(ql.locator("svg").first()).toBeVisible();
    await expect(ql.locator("body")).not.toContainText(/Tuyến|ĐL |Nhận:/);
  }

  for (const url of ["/ops", "/ops/scan", "/ops/orders", `/ops/orders/${code}`, "/ops/boxes", `/ops/boxes/${box}`,
    "/ops/handovers", "/ops/handovers/new", "/ops/incidents", "/ops/ledger", "/ops/accounts", "/ops/trips"]) {
    await audit(ql, url, problems);
  }

  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/trips");
  await owner.getByLabel("Đơn vị trung chuyển").selectOption({ label: "Đối tác trung chuyển" });
  await owner.getByRole("button", { name: "Tạo chuyến" }).click();
  await owner.waitForURL(/\/ops\/trips\/TR-/);
  const trip = owner.url().split("/").pop()!;
  await audit(owner, `/ops/trips/${trip}`, problems);

  const tx = await as(browser, "tx01@demo.test");
  await audit(tx, "/ops", problems);
  await audit(tx, "/ops/scan", problems);
  const scanBox = tx.getByLabel("Mã cần quét");
  await scanBox.fill(`PK:${code}:${pin}`);
  await scanBox.press("Enter");
  await tx.waitForURL(new RegExp(`/ops/pickup/${code}`));
  await audit(tx, `/ops/pickup/${code}`, problems);

  const partner = await as(browser, "doitac@demo.test");
  await audit(partner, "/partner", problems);
  await audit(partner, `/partner/trips/${trip}`, problems);
  await expect(partner.getByText("Không tìm thấy chuyến.")).toHaveCount(0);

  expect(problems, JSON.stringify(problems, null, 2)).toEqual([]);
});
