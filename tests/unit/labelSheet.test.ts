import { describe, expect, it } from "vitest";
import { chunk, parseLabelRequest } from "@/app/print/c/labelParams";

describe("label sheet request", () => {
  it("reads repeated and comma-separated order/box codes, trims and de-duplicates", () => {
    expect(parseLabelRequest({ order: ["AB12-CD34-E", " AB12-CD34-E ", "ab12-cd34-e", "Ab12-cD34-E"], box: "01-000001,01-000002" })).toEqual({
      orders: ["AB12-CD34-E"],
      boxes: ["01-000001", "01-000002"],
      copies: 1,
    });
  });

  it("clamps copies to 1..20 and caps the number of codes", () => {
    expect(parseLabelRequest({ copies: "99" }).copies).toBe(20);
    expect(parseLabelRequest({ copies: "x" }).copies).toBe(1);
    const many = Array.from({ length: 80 }, (_, i) => `O${i}`).join(",");
    expect(parseLabelRequest({ order: many }).orders).toHaveLength(50);
  });

  it("splits labels into A4 pages", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 24)).toEqual([]);
  });
});
