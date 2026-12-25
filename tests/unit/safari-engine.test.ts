import { describe, expect, test } from "vitest";
import { isSafariEngine } from "@/components/media/upload";

// iPhone test run 20/11/2026: Safari's engine sends an empty body when the Blob client streams an upload, so
// uploads there must not use the streaming (progress) path. Every browser on iPhone/iPad is Safari's engine.
const UA = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneZalo: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo iOS",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  androidChrome: "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  windowsEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
};

describe("isSafariEngine", () => {
  test("every browser on iPhone and Safari on a Mac — not Chrome/Edge/Android", () => {
    expect(isSafariEngine(UA.iphoneSafari)).toBe(true);
    expect(isSafariEngine(UA.iphoneChrome)).toBe(true);
    expect(isSafariEngine(UA.iphoneZalo)).toBe(true); // opening the customer link from Zalo on iPhone
    expect(isSafariEngine(UA.macSafari)).toBe(true);
    expect(isSafariEngine(UA.macSafari, 5)).toBe(true); // iPad in desktop mode
    expect(isSafariEngine(UA.macChrome)).toBe(false);
    expect(isSafariEngine(UA.androidChrome)).toBe(false);
    expect(isSafariEngine(UA.windowsEdge)).toBe(false);
  });
});
