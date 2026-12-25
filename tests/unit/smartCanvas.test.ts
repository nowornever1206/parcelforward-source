import { describe, expect, it } from "vitest";
import { parseStoredVideoQuality, qualityPreset, recorderOptions, videoCapBytes } from "@/components/media/quality";
import { clampStaticBlocks, shouldEmitVfrFrame } from "@/components/media/smartCanvas";

describe("Gói 2 Smart Canvas Video Compression (Δ=0 + Motion-Adaptive VFR)", () => {
  it("clamps static noisy background blocks to exact reference pixels (Δ=0) while preserving moving blocks", () => {
    const w = 32;
    const h = 32; // 2x2 = 4 blocks of 16x16
    const ref = new Uint8ClampedArray(w * h * 4).fill(100);
    const curr = new Uint8ClampedArray(w * h * 4);

    // Fill entire frame with small camera sensor noise (+4 luma < threshold 11)
    for (let i = 0; i < curr.length; i += 4) {
      curr[i] = 104;
      curr[i + 1] = 104;
      curr[i + 2] = 104;
      curr[i + 3] = 255;
    }

    // Paint strong motion (luma 220 -> Δ=120 >= 11) ONLY in top-left 16x16 block (0..15, 0..15)
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const idx = (y * w + x) * 4;
        curr[idx] = 220;
        curr[idx + 1] = 220;
        curr[idx + 2] = 220;
      }
    }

    const stats = clampStaticBlocks(curr, ref, w, h, 11, 16);
    expect(stats.totalBlocks).toBe(4);
    expect(stats.activeBlocks).toBe(1);
    expect(stats.clampedBlocks).toBe(3);
    expect(stats.activeRatio).toBe(0.25);

    // Moving block kept fresh pixels AND updated reference buffer
    expect(curr[0]).toBe(220);
    expect(ref[0]).toBe(220);

    // Static noisy block (top-right x=16, y=0) clamped back to exact reference 100 (Δ = 0!)
    const staticIdx = (0 * w + 16) * 4;
    expect(curr[staticIdx]).toBe(100);
    expect(ref[staticIdx]).toBe(100);
  });

  it("throttles static scenes to idleFps while emitting active scenes at activeFps and ticking every second", () => {
    // Active motion: 90ms elapsed at 12fps (83.3ms interval) -> emit!
    expect(shouldEmitVfrFrame({
      nowMs: 1090,
      lastEmitMs: 1000,
      lastEmitSec: 1,
      activeRatio: 0.12,
      activeFps: 12,
      idleFps: 2,
    })).toBe(true);

    // Static scene within same second: 200ms elapsed at 2fps (500ms interval) -> SKIP frame!
    expect(shouldEmitVfrFrame({
      nowMs: 1200,
      lastEmitMs: 1000,
      lastEmitSec: 1,
      activeRatio: 0.0,
      activeFps: 12,
      idleFps: 2,
    })).toBe(false);

    // Static scene after 500ms -> emit idle heartbeat!
    expect(shouldEmitVfrFrame({
      nowMs: 1500,
      lastEmitMs: 1000,
      lastEmitSec: 1,
      activeRatio: 0.0,
      activeFps: 12,
      idleFps: 2,
    })).toBe(true);

    // Static scene when wall-clock second rolls over (1 -> 2) -> emit so burned-in clock ticks!
    expect(shouldEmitVfrFrame({
      nowMs: 2010,
      lastEmitMs: 1850,
      lastEmitSec: 1,
      activeRatio: 0.0,
      activeFps: 12,
      idleFps: 2,
    })).toBe(true);
  });

  it("defaults warehouse stations to 'smart' ultra-compressed preset (320 kbps, 12fps, mic off)", () => {
    expect(parseStoredVideoQuality(null)).toBe("smart");
    const p = qualityPreset("smart");
    expect(p.bps).toBe(320_000);
    expect(p.fps).toBe(12);
    expect(p.idleFps).toBe(2);
    expect(p.audio).toBe(false);
    expect(p.smartClamp).toBe(true);

    const opts = recorderOptions("smart", "video/webm;codecs=vp9");
    expect(opts.videoBitsPerSecond).toBe(320_000);
    expect(opts.audioBitsPerSecond).toBeUndefined();
    expect(opts.mimeType).toBe("video/webm;codecs=vp9");
  });

  // Audit 21/11/2026 (10-bot review).
  it("keeps a small high-contrast object (8x8 px across four blocks) instead of averaging it away", () => {
    const w = 32, h = 32;
    const ref = new Uint8ClampedArray(w * h * 4).fill(120);
    const curr = new Uint8ClampedArray(ref);
    for (let y = 12; y < 20; y++) for (let x = 12; x < 20; x++) { const i = (y * w + x) * 4; curr[i] = curr[i + 1] = curr[i + 2] = 20; }
    const stats = clampStaticBlocks(curr, ref, w, h, 11, 16);
    expect(stats.activeBlocks).toBe(4);
    expect(curr[(15 * w + 15) * 4]).toBe(20); // the object is in the recorded frame
  });

  it("still clamps sensor noise (small changes everywhere, a single stray pixel)", () => {
    const w = 32, h = 32;
    const ref = new Uint8ClampedArray(w * h * 4).fill(120);
    const curr = new Uint8ClampedArray(ref);
    for (let i = 0; i < curr.length; i += 4) curr[i] = curr[i + 1] = curr[i + 2] = 120 + ((i / 4) % 7) - 3;
    curr[0] = curr[1] = curr[2] = 250; // one hot pixel
    expect(clampStaticBlocks(curr, ref, w, h, 11, 16).activeBlocks).toBe(0);
  });

  it("emits ~12 fps while moving with the real 83 ms draw timer (was 6 fps)", () => {
    let lastEmitMs = 0, lastEmitSec = 0, emitted = 0;
    const start = 1_000_000_000_000;
    for (let t = start; t < start + 10_000; t += Math.round(1000 / 12)) {
      if (shouldEmitVfrFrame({ nowMs: t, lastEmitMs, lastEmitSec, activeRatio: 1, activeFps: 12, idleFps: 2 })) {
        emitted++; lastEmitMs = t; lastEmitSec = Math.floor(t / 1000);
      }
    }
    expect(emitted).toBeGreaterThanOrEqual(115);
    expect(emitted).toBeLessThanOrEqual(122);
  });

  it("a video file cap follows the longest in-app recording", () => {
    expect(videoCapBytes(60)).toBe(Math.ceil(60 * (1_564_000 / 8) * 1.25));
    expect(videoCapBytes(600)).toBeLessThan(150 * 1048576);
  });
});
