import { describe, expect, it } from "vitest";
import { stampLines } from "@/components/media/stamp";

describe("video stamp text", () => {
  it("shows order code, Vietnam local time and staff name", () => {
    // 2026-11-16 03:04:05 UTC is 10:04:05 in Ho Chi Minh City (UTC+7)
    const lines = stampLines({ orderCode: "7K2M-9QX4-R", staffName: "Nguyễn Kho" }, new Date("2026-11-16T03:04:05Z"));
    expect(lines[0]).toBe("Đơn 7K2M-9QX4-R");
    expect(lines[1]).toContain("16/11/2026");
    expect(lines[1]).toContain("10:04:05");
    expect(lines[2]).toBe("NV: Nguyễn Kho");
  });

  it("uses Vietnam time even near midnight UTC", () => {
    const lines = stampLines({ orderCode: "A", staffName: "B" }, new Date("2026-11-16T20:00:00Z"));
    expect(lines[1]).toContain("17/11/2026");
    expect(lines[1]).toContain("03:00:00");
  });
});
