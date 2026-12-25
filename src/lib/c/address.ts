import intl from "@/data/intlAddress.json";
import { isIntlCountry } from "./countries";

// Address rules per destination country, from Google's open address data (libaddressinput, the data Chrome
// and Android use), downloaded once into src/data/intlAddress.json. require: A address, C city, S state, Z postcode.
type Rule = { zip: string; zipex: string; require: string; upper: string; stateType: string; zipType: string; states: [string, string][] };
const RULES = intl as unknown as Record<string, Rule>;

export const intlRule = (cc: string): Rule | null => RULES[String(cc).toUpperCase()] ?? null;
export const needsState = (cc: string) => Boolean(intlRule(cc)?.require.includes("S"));
export const stateOptions = (cc: string) => intlRule(cc)?.states ?? [];

const STATE_LABEL: Record<string, string> = { state: "Bang", province: "Tỉnh/bang", prefecture: "Tỉnh (prefecture)", county: "Thành phố/huyện (county)", area: "Khu vực", district: "Quận/huyện", region: "Vùng", parish: "Giáo xứ", island: "Đảo", oblast: "Tỉnh", department: "Tỉnh", canton: "Bang (canton)", emirate: "Tiểu vương quốc", do_si: "Tỉnh/thành", county_district: "Hạt" };
export const stateLabel = (cc: string) => STATE_LABEL[intlRule(cc)?.stateType ?? "province"] ?? "Tỉnh/bang";
export const postcodeLabel = (cc: string) => (intlRule(cc)?.zipType === "zip" ? "Mã ZIP" : "Mã bưu chính");
export const postcodeExample = (cc: string) => intlRule(cc)?.zipex ?? "";

/** Postcode as the post office writes it: trimmed, single spaces, upper case. */
export const normalizePostcode = (pc: string) => String(pc ?? "").trim().replace(/\s+/g, " ").toUpperCase();

/** null when fine, else the message to show under the field. */
export function postcodeError(cc: string, pc: string): string | null {
  const r = intlRule(cc);
  const v = normalizePostcode(pc);
  if (!v) return "Nhập mã bưu chính.";
  if (!r?.zip) return null;
  return new RegExp(`^(?:${r.zip})$`, "i").test(v) ? null : `Mã bưu chính chưa đúng mẫu của nước này. Ví dụ: ${r.zipex}`;
}

/** A state value is the code (CA) or the name (California) from the list; both are accepted. */
export function stateError(cc: string, s: string): string | null {
  const v = String(s ?? "").trim();
  const opts = stateOptions(cc);
  if (!v) return needsState(cc) ? `Chọn ${stateLabel(cc).toLowerCase()}.` : null;
  if (!opts.length) return null;
  const low = v.toLowerCase();
  return opts.some(([k, n]) => k.toLowerCase() === low || n.toLowerCase() === low) ? null : `Chọn ${stateLabel(cc).toLowerCase()} trong danh sách.`;
}

/** Errors for the foreign receiver address, keyed by field. Shared by the form and the server. */
export function intlAddressErrors(a: { country: string; address: string; city: string; state: string; postcode: string }) {
  const e: Partial<Record<"country" | "address" | "city" | "state" | "postcode", string>> = {};
  if (!isIntlCountry(a.country)) { e.country = "Chọn nước nhận."; return e; }
  if (!String(a.address ?? "").trim()) e.address = "Nhập số nhà, tên đường.";
  if (!String(a.city ?? "").trim()) e.city = "Nhập thành phố.";
  const s = stateError(a.country, a.state);
  if (s) e.state = s;
  const p = postcodeError(a.country, a.postcode);
  if (p) e.postcode = p;
  return e;
}
