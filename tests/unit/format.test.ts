import { describe, expect, test } from "vitest";
import { formatDate, formatDateTime, formatInt, formatKg, formatVnd } from "@/lib/format";

describe("formatVnd", () => {
  test("shows whole dong with the dong sign and thousands separators", () => {
    expect(formatVnd(1250000)).toMatch(/1\.250\.000\s?₫/);
  });

  test("never shows decimals", () => {
    expect(formatVnd(1250000.4)).toMatch(/^1\.250\.000\s?₫$/);
    expect(formatVnd(0)).toMatch(/^0\s?₫$/);
  });
});

describe("formatKg / formatInt", () => {
  test("trims useless decimals", () => {
    expect(formatKg(2)).toBe("2 kg");
    expect(formatKg(2.5)).toBe("2,5 kg");
  });

  test("groups thousands", () => {
    expect(formatInt(12480)).toBe("12.480");
  });
});

describe("date formatting", () => {
  test("always uses the Vietnam time zone, whatever the machine's zone", () => {
    // 02:30 UTC is 09:30 in Vietnam (UTC+7)
    const out = formatDateTime("2026-11-16T02:30:00Z", "vi");
    expect(out).toContain("09:30");
    expect(out).toContain("16/11/2026");
  });

  test("formats the date alone", () => {
    expect(formatDate("2026-11-16T20:00:00Z", "vi")).toContain("17/11/2026"); // already the next day in Vietnam
  });
});
