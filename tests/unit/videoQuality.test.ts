import { describe, expect, it } from "vitest";
import { parseVideoQuality, recorderOptions, videoConstraints } from "@/components/media/quality";

describe("evidence video quality", () => {
  it("defaults to 720p at about 1.5 Mbps", () => {
    const q = parseVideoQuality(null);
    expect(q).toBe("720p");
    expect(videoConstraints(q)).toMatchObject({ width: { ideal: 1280 }, height: { ideal: 720 } });
    expect(recorderOptions(q, "video/webm").videoBitsPerSecond).toBe(1_500_000);
    expect(recorderOptions(q, "video/webm").mimeType).toBe("video/webm");
  });

  it("480p asks for 854x480 and a lower bitrate", () => {
    const q = parseVideoQuality("480p");
    expect(videoConstraints(q)).toMatchObject({ width: { ideal: 854 }, height: { ideal: 480 } });
    expect(recorderOptions(q, "").videoBitsPerSecond).toBeLessThan(1_000_000);
    expect(recorderOptions(q, "")).not.toHaveProperty("mimeType");
  });

  it("ignores junk stored values", () => {
    expect(parseVideoQuality("4k")).toBe("720p");
  });
});
