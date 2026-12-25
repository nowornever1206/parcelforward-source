import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openNewOrder } from "./helpers";

// One search box in the consolidation header (plan 04: H3.6). Each run creates its own order.
// Chromium (desktop + Android) and Safari on iPhone; iPad Safari is skipped to keep the run short.
test.skip(({ browserName, viewport }) => browserName !== "chromium" && (viewport?.width ?? 1000) > 500, "search: Chromium + iPhone Safari");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

async function search(page: Page, term: string) {
  const box = page.getByRole("searchbox", { name: "Tìm kiếm" });
  await box.fill(term);
  await box.press("Enter");
}

test("H3.6: order code and phone jump to the order; another agency finds nothing", async ({ browser }) => {
  const phone = `0913${String(Date.now()).slice(-6)}`;
  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill(phone);
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const link = ql.getByRole("link", { name: "Mở đơn" });
  await expect(link).toBeVisible();
  const code = (await link.getAttribute("href"))!.split("/").pop()!;

  await open(ql, "/ops");
  await search(ql, code.toLowerCase());
  await expect(ql).toHaveURL(new RegExp(`/ops/orders/${code}$`));
  await expect(ql.getByTestId("order-code")).toHaveText(code);

  // Searching by phone or name is owner-only (customer details are owner-only, search.ts): the owner jumps to
  // the order; the agency manager gets no match from a phone number.
  const own = await as(browser, "owner@demo.test");
  await open(own, "/ops");
  await search(own, phone);
  await expect(own).toHaveURL(new RegExp(`/ops/orders/${code}$`));
  await open(ql, "/ops");
  await search(ql, phone);
  await expect(ql).toHaveURL(/\/ops\/orders$/); // unit 03: no phone in the URL

  const other = await as(browser, "ql02@demo.test");
  await search(other, code);
  await expect(other).toHaveURL(/\/ops\/orders$/);
  await expect(other.getByRole("link", { name: code })).toHaveCount(0);
});
