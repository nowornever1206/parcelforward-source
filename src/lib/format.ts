// Formatting helpers. Output is deterministic (fixed locale and time zone) so that the server and
// the browser render the same text and hydration never mismatches.

const TZ = "Asia/Ho_Chi_Minh";

const vnd = new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 });
const int = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const kg = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

// Money is whole VND (decision A-09): no decimals anywhere.
export function formatVnd(amount: number): string {
  return vnd.format(Math.round(amount));
}

export function formatInt(n: number): string {
  return int.format(n);
}

export function formatKg(value: number): string {
  return `${kg.format(value)} kg`;
}

export function formatDateTime(iso: string, lang: "vi" | "en" = "vi"): string {
  return new Intl.DateTimeFormat(lang === "vi" ? "vi-VN" : "en-GB", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

export function formatDate(iso: string, lang: "vi" | "en" = "vi"): string {
  return new Intl.DateTimeFormat(lang === "vi" ? "vi-VN" : "en-GB", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(iso));
}

// Today's date in Vietnam as YYYY-MM-DD (toISOString gives the UTC date: yesterday before 07:00 in Vietnam).
export function vnToday(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
