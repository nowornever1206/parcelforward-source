import { describe, expect, it } from "vitest";
import { MAX_PHOTO_EDGE, resizeDims } from "@/components/media/resize";

describe("photo resize dimensions", () => {
  it("caps the long edge at 1600 and keeps the aspect ratio", () => {
    expect(MAX_PHOTO_EDGE).toBe(1600);
    expect(resizeDims(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(resizeDims(3000, 4000)).toEqual({ width: 1200, height: 1600 });
  });

  it("leaves small photos alone", () => {
    expect(resizeDims(1200, 900)).toEqual({ width: 1200, height: 900 });
    expect(resizeDims(1600, 1600)).toEqual({ width: 1600, height: 1600 });
  });

  it("rounds and never returns zero", () => {
    expect(resizeDims(10000, 3)).toEqual({ width: 1600, height: 1 });
    expect(resizeDims(4001, 2999)).toEqual({ width: 1600, height: 1199 });
  });
});
