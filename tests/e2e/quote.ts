import { expect, type Page } from "@playwright/test";
import { open } from "./helpers";

// Plan 09 steps through the real screens: customer photo, agency quote, customer accepts; inspection photo.

export const jpeg = (name: string) => ({ name, mimeType: "image/jpeg", buffer: Buffer.from(`fake-jpeg-${name}-${Math.random()}`) });

/** The agency quotes on the order page, then the customer accepts on the link. Returns the pickup PIN. */
export async function quoteAndAccept(staff: Page, customer: Page, code: string, fee = "120000"): Promise<string> {
  await open(staff, `/ops/orders/${code}`);
  await staff.getByLabel("Cước báo giá (VND)").fill(fee);
  await staff.getByRole("button", { name: "Gửi báo giá" }).click();
  await expect(staff.getByText("Đã gửi báo giá. Chờ khách xác nhận trên link.")).toBeVisible();
  await customer.reload();
  await customer.waitForSelector('html[data-hydrated="true"]');
  await expect(customer.getByTestId("quote-fee")).toContainText(Number(fee).toLocaleString("vi-VN"));
  await customer.getByLabel(/điều khoản dịch vụ/).check();
  await customer.getByRole("button", { name: "Đồng ý báo giá" }).click();
  await expect(customer.getByText("Bạn đã đồng ý báo giá")).toBeVisible();
  return (await customer.getByTestId("pickup-pin").textContent())!.trim();
}

/** Warehouse, while checking: photo of the opened goods (required before saving the count). */
export async function inspectPhoto(kho: Page) {
  await kho.getByTestId("inspect-photo").setInputFiles(jpeg("kiem.jpg"));
  await expect(kho.getByTestId("inspect-count")).toContainText("Đã chụp 1 ảnh kiểm");
}

/** New driver → warehouse handover: keep only this order's parcels (the demo copy may hold parcels left over
 *  from interrupted runs; parcels on another unconfirmed handover are disabled by the screen). */
export async function pickOnlyOrderParcels(driver: Page, orderCode: string) {
  for (const label of await driver.locator("label.check").all()) {
    const input = label.locator("input[type=checkbox]");
    if (await input.isDisabled()) continue;
    if ((await label.innerText()).includes(orderCode)) await input.check();
    else await input.uncheck();
  }
}
