// Plan 11: destinations Ellie serves (from the agency price list, 13.11.2026). ISO 3166 two-letter codes.
export const INTL_COUNTRY_VI: Record<string, string> = {
  US: "Mỹ", CA: "Canada", MX: "Mexico", GB: "Anh (UK)", AU: "Úc", NZ: "New Zealand",
  JP: "Nhật Bản", KR: "Hàn Quốc", TW: "Đài Loan", PH: "Philippines", MY: "Malaysia",
  DE: "Đức", FR: "Pháp", NL: "Hà Lan", BE: "Bỉ", AT: "Áo", DK: "Đan Mạch", IT: "Ý", PL: "Ba Lan",
  ES: "Tây Ban Nha", PT: "Bồ Đào Nha", IE: "Ireland", CZ: "Séc", LU: "Luxembourg", EE: "Estonia",
  LT: "Litva", LV: "Latvia", FI: "Phần Lan", BG: "Bulgaria", RO: "Romania", HU: "Hungary",
  CH: "Thụy Sĩ", NO: "Na Uy", SE: "Thụy Điển",
};

/** Most common first (Ellie's main lines), then the rest by name. */
export const INTL_COUNTRY_ORDER = ["US", "AU", "GB", "CA", "NZ", "DE", "FR", "JP", "KR", "TW"].concat(
  Object.keys(INTL_COUNTRY_VI).filter((c) => !["US", "AU", "GB", "CA", "NZ", "DE", "FR", "JP", "KR", "TW"].includes(c)).sort((a, b) => INTL_COUNTRY_VI[a].localeCompare(INTL_COUNTRY_VI[b], "vi")),
);

/** International dialling code per destination (ITU E.164), for the receiver phone picker. */
export const DIAL_CODE: Record<string, string> = {
  US: "1", CA: "1", MX: "52", GB: "44", AU: "61", NZ: "64", JP: "81", KR: "82", TW: "886", PH: "63", MY: "60",
  DE: "49", FR: "33", NL: "31", BE: "32", AT: "43", DK: "45", IT: "39", PL: "48", ES: "34", PT: "351", IE: "353",
  CZ: "420", LU: "352", EE: "372", LT: "370", LV: "371", FI: "358", BG: "359", RO: "40", HU: "36", CH: "41", NO: "47", SE: "46",
};

/** Flag emoji from the two letters (regional indicator symbols). */
export const flag = (c: string) => String.fromCodePoint(...[...c.toUpperCase()].map((ch) => 0x1f1a5 + ch.charCodeAt(0)));

/** "+<code> <number>" from the picked country and the typed number. A number typed with "+" is kept as typed;
 *  the national trunk 0 is dropped (07700… in the UK → +44 7700…), except in Italy where it is part of the number. */
export function joinIntlPhone(country: string, local: string) {
  const t = local.trim();
  if (!t || t.startsWith("+")) return t;
  return `+${DIAL_CODE[country] ?? ""} ${country === "IT" ? t : t.replace(/^0+/, "")}`;
}

/** Inverse of joinIntlPhone for a saved number: which country code it starts with, and the rest. */
export function splitIntlPhone(phone: string, fallback: string): { country: string; local: string } {
  const p = phone.trim();
  if (!p.startsWith("+")) return { country: fallback, local: p };
  const codes = [fallback, ...Object.keys(DIAL_CODE)].filter((c) => DIAL_CODE[c]);
  const hit = codes
    .filter((c) => new RegExp(`^\\+${DIAL_CODE[c]}(?:[\\s.-]|$)`).test(p))
    .sort((a, b) => DIAL_CODE[b].length - DIAL_CODE[a].length)[0];
  return hit ? { country: hit, local: p.slice(DIAL_CODE[hit].length + 1).trim() } : { country: fallback, local: p };
}

export const isIntlCountry =(c: string) => Object.hasOwn(INTL_COUNTRY_VI, String(c).toUpperCase());
export const countryVi = (c: string | null | undefined) => (c ? INTL_COUNTRY_VI[c.toUpperCase()] ?? c : "");
