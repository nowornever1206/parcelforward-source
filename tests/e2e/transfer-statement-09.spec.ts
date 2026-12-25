import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PASSWORD } from "./env";
import { login, open, openNewOrder } from "./helpers";
import { stepUp } from "./totp";

// Unit 09: the owner turns transfer on; manager 01 moves a draft order to agency 02; manager 02 sees origin and
// current agency; manager 01 keeps only the summary; manager 01 reads and exports the agency statement and cannot
// export agency 02's.
test.skip(({ browserName }) => browserName !== "chromium", "multi-role flow: Chromium only");

async function as(browser: Browser, email: string): Promise<Page> {
  const ctx = await browser.newContext({ ...test.info().project.use });
  const page = await ctx.newPage();
  await login(page, { email, password: DEMO_PASSWORD });
  return page;
}

test("transfer switched on by the owner, then agency statement on screen and in Excel", async ({ browser }) => {
  test.slow(); // step-up codes are one per 30 s per account across workers
  test.setTimeout(240_000);
  const owner = await as(browser, "owner@demo.test");
  await open(owner, "/ops/settings");
  const toggle = owner.getByLabel("Cho phép điều chuyển đơn sang đại lý khác");
  if (!(await toggle.isChecked())) {
    await toggle.check();
    await owner.getByRole("button", { name: "Lưu cài đặt" }).click();
    await expect(owner.getByText("Đã lưu cài đặt. Áp dụng ngay.")).toBeVisible({ timeout: 90_000 }); // step-up waits for a free TOTP step
  }

  const ql = await as(browser, "ql01@demo.test");
  await open(ql, "/ops/orders");
  await openNewOrder(ql);
  await ql.getByLabel("SĐT người gửi").fill("0912345609");
  await ql.getByRole("button", { name: "Tạo đơn và lấy link khai báo" }).click();
  const href = (await ql.getByRole("link", { name: "Mở đơn" }).getAttribute("href"))!;
  const code = href.split("/").pop()!;
  await open(ql, href);
  await ql.getByRole("tab", { name: "Điều chuyển" }).click();
  const target = ql.getByLabel("Đại lý nhận xử lý");
  await target.selectOption((await target.locator("option", { hasText: /^02 · / }).getAttribute("value"))!);
  await ql.getByLabel("Lý do điều chuyển (bắt buộc)").fill("Kho 01 quá tải");
  await ql.getByRole("button", { name: "Điều chuyển đại lý" }).click();
  await expect(ql.getByTestId("transferred-summary")).toBeVisible();
  await expect(ql.getByText("Đại lý gốc: ĐL 01 → Xử lý: ĐL 02")).toBeVisible();
  await expect(ql.getByText("Kho 01 quá tải", { exact: false })).toBeVisible();

  const ql2 = await as(browser, "ql02@demo.test");
  await open(ql2, `/ops/orders/${code}`);
  await expect(ql2.getByTestId("order-code")).toHaveText(code);
  await expect(ql2.getByText("Đại lý gốc: ĐL 01 → Xử lý: ĐL 02")).toBeVisible();

  await stepUp(ql, "ql01@demo.test"); // unit 10a: exports need a fresh two-step code
  await open(ql, "/ops/ledger/statement");
  await expect(ql.getByTestId("statement-closing")).toBeVisible();
  const download = ql.waitForEvent("download");
  await ql.getByRole("link", { name: "Xuất Excel (.xlsx)" }).click();
  expect((await download).suggestedFilename()).toMatch(/^sao-ke-dl-01-.*\.xlsx$/);

  // Agency 02's id from the owner's picker; manager 01 is refused.
  await open(owner, "/ops/ledger/statement");
  const ag02 = await owner.locator('select[name="agency"] option', { hasText: /^02 · / }).getAttribute("value");
  const res = await ql.request.get(`/api/c-report?format=statement&agency=${ag02}&from=2026-01-01&to=2026-01-31`);
  expect(res.status()).toBe(404);
});
