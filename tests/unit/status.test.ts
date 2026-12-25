import { describe, expect, test } from "vitest";
import { en, vi } from "@/lib/i18n/messages";
import { ORDER_LABELS, PATH, STATUS_META, pathIndex, statusLabel } from "@/lib/status";

describe("order status labels", () => {
  test("there are exactly the ten labels the Product Owner proposed", () => {
    expect(ORDER_LABELS).toHaveLength(10);
  });

  test("every label has an icon and a Vietnamese and English text", () => {
    for (const label of ORDER_LABELS) {
      const meta = STATUS_META[label];
      expect(meta.icon).toBeTruthy();
      expect(meta.vi.length).toBeGreaterThan(0);
      expect(meta.en.length).toBeGreaterThan(0);
    }
  });

  test("labels read correctly in both languages", () => {
    expect(statusLabel("awaiting_confirmation", "vi")).toBe("Chờ xác nhận giá");
    expect(statusLabel("awaiting_confirmation", "en")).toBe("Awaiting price confirmation");
  });

  test("the normal path runs from created to completed and excludes problem and cancelled", () => {
    expect(PATH[0]).toBe("created");
    expect(PATH[PATH.length - 1]).toBe("completed");
    expect(PATH).not.toContain("problem");
    expect(PATH).not.toContain("cancelled");
    expect(pathIndex("dispatched")).toBeGreaterThan(pathIndex("paid"));
  });
});

describe("customer messages", () => {
  test("Vietnamese and English have the same keys", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(vi).sort());
  });

  test("no message is empty", () => {
    for (const [key, value] of Object.entries(vi)) expect(value.trim(), key).not.toBe("");
    for (const [key, value] of Object.entries(en)) expect(value.trim(), key).not.toBe("");
  });
});
