import { expect, type Locator, type Page } from "@playwright/test";
import { postcodeLabel, stateLabel } from "../../src/lib/c/address";
import { jpeg } from "./quote";

// The customer declaration on /k/<token> is a 5-step wizard (src/components/c/order/OrderWizard.tsx).
// declareOrder walks it from whatever step is shown to the end. A field given in `d` is always filled;
// a field left out keeps what the page already holds (prefill, earlier edit) or gets the default when empty.

export type Declaration = {
  senderName?: string; senderPhone?: string;
  parcels?: string; weight?: string; items?: [name: string, qty: string, unit?: string][]; note?: string; special?: (string | RegExp)[];
  receiverName?: string; receiverPhone?: string; province?: string; ward?: string; street?: string;
  deliveryMode?: "Giao tận nơi" | "Ra bãi lấy"; payer?: "Người gửi trả" | "Người nhận trả"; cod?: string;
  intl?: { country: string; state?: string; city?: string; postcode?: string; street?: string; value?: string };
  sendMode?: "Xe tới lấy" | "Tự mang tới"; senderProvince?: string; senderWard?: string; senderStreet?: string;
  /** Stop as soon as this step (1–5) shows, before filling it. */
  stopAt?: number;
  /** Tick "Tôi đồng ý" and "Tôi cam kết" on step 5 (default true). */
  tick?: boolean;
  /** Press the last button ("Gửi khai báo" / "Lưu thay đổi") (default true). */
  submit?: boolean;
};

const HCM = "TP. Hồ Chí Minh";
const HN = "Hà Nội";
const WARD: Record<string, string> = { [HCM]: "Phường Bến Thành", [HN]: "Phường Hoàn Kiếm" };

/** The field whose label is exactly `text` (a required field's label ends in "*"). */
export const field = (page: Page, text: string) => page.getByLabel(new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\*?$`));

export async function currentStep(page: Page): Promise<number> {
  const h = page.getByRole("heading", { name: /^Bước \d\/5/ });
  return Number((await h.textContent())!.match(/Bước (\d)\/5/)![1]);
}

async function put(l: Locator, value: string | undefined, dflt: string) {
  if (await l.isDisabled()) return;
  if (value !== undefined) await l.fill(value);
  else if (!(await l.inputValue())) await l.fill(dflt);
}

type Opt = string | { label: string };
async function choose(l: Locator, value: Opt | undefined, dflt: Opt) {
  if (await l.isDisabled()) return;
  if (value !== undefined) await l.selectOption(value);
  else if (!(await l.inputValue())) await l.selectOption(dflt);
}

/** A pick card (role="radio", aria-label "Title: sub"); with no title given, keeps a choice already made. */
async function pickCard(page: Page, title: string | undefined, dflt: string) {
  const group = page.getByRole("radiogroup").filter({ has: page.getByRole("radio", { name: new RegExp(`^${dflt}(:|$)`) }) });
  if (title === undefined && (await group.locator('[aria-checked="true"]').count())) return;
  await page.getByRole("radio", { name: new RegExp(`^${title ?? dflt}(:|$)`) }).click();
}

/** Province select, then a ward that belongs to it, then the street (step 4 "nhận", step 5 "lấy hàng"/"người gửi"). */
async function address(page: Page, who: string, a: { province?: string; ward?: string; street?: string }, dflt: { province: string; street: string }) {
  const prov = field(page, `Tỉnh/thành ${who}`);
  await choose(prov, a.province, dflt.province);
  const ward = field(page, `Phường/xã ${who}`);
  const p = await prov.inputValue();
  const firstWard = async () => (await page.locator(`datalist[id="wards-${who.replace(/\s/g, "-")}"] option`).first().getAttribute("value"))!;
  if (a.ward !== undefined) await ward.fill(a.ward);
  else if (!(await ward.inputValue())) await ward.fill(WARD[p] ?? (await firstWard()));
  await put(field(page, `Số nhà, tên đường (${who})`), a.street, dflt.street);
}

export async function declareOrder(page: Page, d: Declaration = {}) {
  for (;;) {
    const step = await currentStep(page);
    if (d.stopAt === step) return;
    if (step === 1) {
      await put(page.getByLabel("Họ tên người gửi"), d.senderName, "Nguyễn Văn Gửi");
      await put(page.getByLabel("SĐT người gửi"), d.senderPhone, "0912345678");
    } else if (step === 2) {
      const kind = d.intl ? "Quốc tế" : "Trong nước";
      const card = page.getByRole("radio", { name: new RegExp(`^${kind}`) });
      if (!(await card.isDisabled()) && (await card.getAttribute("aria-checked")) !== "true") await card.click();
      if (d.intl) await choose(page.getByLabel("Nước nhận hàng"), d.intl.country, d.intl.country);
      else await choose(page.getByLabel("Tỉnh/thành nhận hàng"), d.province, HCM);
    } else if (step === 3) {
      await put(field(page, "Số kiện"), d.parcels, "1");
      await put(page.getByLabel("Tổng cân nặng tự cân (kg)"), d.weight, "3");
      const items: NonNullable<Declaration["items"]> = d.items ?? [["Áo", "1"]];
      for (let i = 0; i < items.length; i++) {
        const name = page.getByLabel(`Món ${i + 1}: tên hàng`);
        if (!(await name.count())) await page.getByRole("button", { name: "Thêm món" }).click();
        await put(name, d.items ? items[i][0] : undefined, items[i][0]);
        await put(field(page, `Số lượng món ${i + 1}`), d.items ? items[i][1] : undefined, items[i][1]);
        const unit = items[i][2];
        if (unit) await field(page, `Đơn vị món ${i + 1}`).selectOption(unit);
        const row = page.locator(".item-row").nth(i);
        if (!(await row.getByText(/Ảnh \(\d+\)/).count())) { await row.locator('input[type="file"]').setInputFiles(jpeg(`mon-${i + 1}.jpg`)); await expect(row.getByText(/Ảnh \(\d+\)/)).toBeVisible(); }
      }
      if (d.note !== undefined) await page.getByLabel("Ghi chú, giấy tờ kèm theo").fill(d.note);
      for (const s of d.special ?? []) await page.getByLabel(s).check();
    } else if (step === 4) {
      await put(page.getByLabel("Họ tên người nhận"), d.receiverName, d.intl ? "John Tran" : "Trần Thị Nhận");
      if (d.intl) {
        const i = d.intl;
        await put(page.getByLabel("SĐT người nhận"), d.receiverPhone, "408 555 0100");
        await put(field(page, "Số nhà, tên đường"), i.street, "100 Main St");
        await put(page.getByLabel("Thành phố"), i.city, "San Jose");
        const state = field(page, stateLabel(i.country));
        if (i.state !== undefined || (await state.count())) await choose(state, i.state, "CA");
        await put(field(page, postcodeLabel(i.country)), i.postcode, "95112");
        await put(page.getByLabel("Tổng giá trị hàng (USD)"), i.value, "120");
      } else {
        await put(page.getByLabel("SĐT người nhận"), d.receiverPhone, "0909123456");
        await address(page, "nhận", d, { province: HCM, street: "34 Lê Lợi" });
        await pickCard(page, d.deliveryMode, "Giao tận nơi");
        await choose(page.getByLabel("Ai trả cước"), d.payer && { label: d.payer }, { label: "Người gửi trả" });
        await put(page.getByLabel("Tiền thu hộ (VND, 0 nếu không)"), d.cod, "0");
      }
    } else {
      await pickCard(page, d.sendMode, "Xe tới lấy");
      const who = (await page.getByRole("radio", { name: /^Tự mang tới:/ }).getAttribute("aria-checked")) === "true" ? "người gửi" : "lấy hàng";
      await address(page, who, { province: d.senderProvince, ward: d.senderWard, street: d.senderStreet }, { province: HN, street: "12 Phố Huế" });
      if (d.tick !== false) {
        await page.getByLabel(/Tôi đồng ý/).check();
        await page.getByLabel(/Tôi cam kết/).check();
      }
      if (d.submit !== false) await page.getByRole("button", { name: /^(Gửi khai báo|Lưu thay đổi)$/ }).click();
      return;
    }
    await page.getByRole("button", { name: "Tiếp tục" }).click();
    await expect(page.getByRole("heading", { name: new RegExp(`^Bước ${step + 1}/5`) })).toBeVisible();
  }
}
