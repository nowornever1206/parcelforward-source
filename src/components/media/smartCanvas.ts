// Gói 2 Smart Warehouse Video Compression Engine (100% client-side, zero server CPU):
//  1. Temporal Block Background Clamping (Δ = 0):
//     Warehouse packing cameras are fixed; 80-90% of the frame is static table/floor/wall covered in
//     random camera sensor noise that wastes 35-45% of encoder bitrate. Clamping low-delta 16×16 blocks
//     to the exact previous reference pixels lets VP9 / HEVC / H.264 encode static regions as 1-bit SKIP blocks.
//  2. Motion-Adaptive Variable Frame Rate (VFR):
//     Emits 12 fps while hands/parcels move, and automatically drops to 1-2 fps during static pauses
//     while keeping the burned-in HH:MM:SS watermark ticking every second.

export type ClampStats = {
  totalBlocks: number;
  activeBlocks: number;
  clampedBlocks: number;
  activeRatio: number;
};

// Fast 16×16 block luma-delta clamping on RGBA buffers (mutates `curr` and updates `ref` in place).
// Stride-samples every 2nd pixel inside each block so a 854×480 frame finishes in < 2 ms on budget phones.
// A block counts as moving when its average change reaches `threshold`, OR when at least STRONG_PIXELS sampled
// pixels changed by `strongDelta` or more. Audit 21/11/2026: with the average alone, a small object (an 8×8 px
// item, a hand at the edge of a block) was averaged away and erased from the evidence video; sensor noise
// rarely moves two pixels of one block by 40 levels at once.
const STRONG_PIXELS = 2;
export function clampStaticBlocks(
  curr: Uint8ClampedArray,
  ref: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 11,
  blockSize = 16,
  strongDelta = 40,
): ClampStats {
  let totalBlocks = 0;
  let activeBlocks = 0;

  for (let by = 0; by < height; by += blockSize) {
    const bh = Math.min(blockSize, height - by);
    for (let bx = 0; bx < width; bx += blockSize) {
      const bw = Math.min(blockSize, width - bx);
      totalBlocks += 1;

      let diffSum = 0;
      let samples = 0;
      let strong = 0;
      for (let y = by; y < by + bh; y += 2) {
        let idx = (y * width + bx) * 4;
        for (let x = 0; x < bw; x += 2) {
          // Fast approximate luma: (R + 2*G + B) >> 2
          const cLuma = (curr[idx] + (curr[idx + 1] << 1) + curr[idx + 2]) >> 2;
          const rLuma = (ref[idx] + (ref[idx + 1] << 1) + ref[idx + 2]) >> 2;
          const d = Math.abs(cLuma - rLuma);
          diffSum += d;
          if (d >= strongDelta) strong += 1;
          samples += 1;
          idx += 8;
        }
      }

      const avgDiff = samples > 0 ? diffSum / samples : 0;
      if (avgDiff >= threshold || strong >= STRONG_PIXELS) {
        // Active motion block: copy fresh pixels into reference buffer
        activeBlocks += 1;
        for (let y = by; y < by + bh; y++) {
          const start = (y * width + bx) * 4;
          const end = start + bw * 4;
          ref.set(curr.subarray(start, end), start);
        }
      } else {
        // Static background block: clamp to exact reference pixels (Δ = 0 for encoder SKIP blocks)
        for (let y = by; y < by + bh; y++) {
          const start = (y * width + bx) * 4;
          const end = start + bw * 4;
          curr.set(ref.subarray(start, end), start);
        }
      }
    }
  }

  return {
    totalBlocks,
    activeBlocks,
    clampedBlocks: totalBlocks - activeBlocks,
    activeRatio: totalBlocks > 0 ? activeBlocks / totalBlocks : 0,
  };
}

// Motion-Adaptive VFR gate: emits at activeFps when >= 3% of blocks move, drops to idleFps when static,
// and guarantees at least 1 frame whenever the wall-clock second rolls over (so watermark clock stays live).
export function shouldEmitVfrFrame(input: {
  nowMs: number;
  lastEmitMs: number;
  lastEmitSec: number;
  activeRatio: number;
  activeFps: number;
  idleFps: number;
  motionRatioThreshold?: number;
}): boolean {
  if (input.lastEmitMs === 0) return true;
  const elapsed = input.nowMs - input.lastEmitMs;
  const isMoving = input.activeRatio >= (input.motionRatioThreshold ?? 0.03);
  // The draw timer ticks every Math.round(1000 / activeFps) ms (83 ms at 12 fps) and jitters a few ms either way.
  // Comparing with the exact interval (83.33 ms) skipped every other tick: 6 fps instead of 12 while moving
  // (audit 21/11/2026). Allow a quarter of a tick early.
  const slack = 250 / Math.max(1, input.activeFps);
  const targetInterval = 1000 / Math.max(1, isMoving ? input.activeFps : input.idleFps);
  if (elapsed + slack >= targetInterval) return true;
  // Always tick when wall-clock second changes so burned-in timestamp never freezes
  const curSec = Math.floor(input.nowMs / 1000);
  if (curSec !== input.lastEmitSec && elapsed + slack >= 1000 / Math.max(1, input.activeFps)) return true;
  return false;
}
