// Burns the order code, date/time and staff name into every recorded video frame, so a packing video
// still proves which order it belongs to and when it was made after it is downloaded or forwarded.
// In "smart" and "480p" modes, also applies Gói 2 Smart Canvas Compression:
//  - 16×16 Temporal Background Clamping (Δ = 0 on static table/wall regions -> encoder SKIP blocks)
//  - Motion-Adaptive VFR (12 fps active / 2 fps static via captureStream(0) + requestFrame())

import { qualityPreset, type VideoQuality } from "./quality";
import { clampStaticBlocks, shouldEmitVfrFrame } from "./smartCanvas";

export type StampInfo = { orderCode: string; staffName: string };

const TIME = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

export function stampLines(info: StampInfo, now: Date): string[] {
  return [`Đơn ${info.orderCode}`, TIME.format(now), `NV: ${info.staffName}`];
}

export function canStamp(): boolean {
  return typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype;
}

type CaptureTrack = MediaStreamTrack & { requestFrame?: () => void };

const REFRESH_MS = 5000;

// Returns a stream to record: camera frames (optionally Δ=0 background-clamped & VFR-gated) with optional watermark stamp.
export function createStampedStream(
  camera: MediaStream,
  video: HTMLVideoElement,
  info?: StampInfo,
  quality: VideoQuality = "smart",
) {
  const preset = qualityPreset(quality);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: preset.smartClamp })!;
  let running = true;
  let timer: number | null = null;
  let refPixels: Uint8ClampedArray | null = null;
  let lastEmitMs = 0;
  let lastEmitSec = 0;
  let lastRefreshMs = 0;

  // Use manual requestFrame() VFR when smartClamp is enabled and supported; otherwise fixed target fps.
  const cap = canvas as HTMLCanvasElement & { captureStream(fps?: number): MediaStream };
  const out = cap.captureStream(preset.smartClamp ? 0 : preset.fps);
  const vTrack = out.getVideoTracks()[0] as CaptureTrack | undefined;
  const supportsManualFrame = preset.smartClamp && typeof vTrack?.requestFrame === "function";

  // If browser lacks requestFrame(), reopen stream at preset.fps cleanly
  const finalOut = supportsManualFrame || !preset.smartClamp ? out : cap.captureStream(preset.fps);
  if (finalOut !== out) out.getTracks().forEach((t) => t.stop());

  const draw = () => {
    if (!running) return;
    const w = video.videoWidth || preset.width;
    const h = video.videoHeight || preset.height;
    const scale = Math.min(1, preset.width / w);
    const cw = Math.max(16, Math.round((w * scale) / 2) * 2); // even dimensions for video encoders
    const ch = Math.max(16, Math.round((h * scale) / 2) * 2);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
      refPixels = null;
    }

    ctx.drawImage(video, 0, 0, cw, ch);

    let activeRatio = 1;
    if (preset.smartClamp) {
      const frame = ctx.getImageData(0, 0, cw, ch);
      // Every REFRESH_MS the whole frame is taken as it is (no clamping), so a slow or faint change the clamp
      // held back (a parcel slid in slowly, light changed) shows up within a few seconds at most.
      if (!refPixels || refPixels.length !== frame.data.length || Date.now() - lastRefreshMs >= REFRESH_MS) {
        refPixels = new Uint8ClampedArray(frame.data);
        lastRefreshMs = Date.now();
        activeRatio = 1;
      } else {
        const stats = clampStaticBlocks(frame.data, refPixels, cw, ch, 11, 16);
        activeRatio = stats.activeRatio;
        ctx.putImageData(frame, 0, 0);
      }
    }

    const nowMs = Date.now();
    const shouldEmit = !supportsManualFrame || shouldEmitVfrFrame({
      nowMs,
      lastEmitMs,
      lastEmitSec,
      activeRatio,
      activeFps: preset.fps,
      idleFps: preset.idleFps,
    });
    if (!shouldEmit) return;

    if (info) {
      const lines = stampLines(info, new Date(nowMs));
      const size = Math.max(13, Math.round(ch / 26));
      ctx.font = `600 ${size}px system-ui, sans-serif`;
      const pad = Math.round(size * 0.5);
      const lineH = Math.round(size * 1.3);
      const boxW = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
      const boxH = lineH * lines.length + pad;
      ctx.fillStyle = "rgba(0,0,0,0.58)";
      ctx.fillRect(pad, ch - boxH - pad, boxW, boxH);
      ctx.fillStyle = "#fff";
      lines.forEach((l, i) => ctx.fillText(l, pad * 2, ch - boxH - pad + lineH * (i + 1) - Math.round(size * 0.25)));
    }

    lastEmitMs = nowMs;
    lastEmitSec = Math.floor(nowMs / 1000);
    if (supportsManualFrame) vTrack?.requestFrame?.();
  };

  // A timer (not requestAnimationFrame) keeps drawing even if the tab is briefly in the background.
  timer = window.setInterval(draw, Math.round(1000 / preset.fps));
  draw();

  if (preset.audio) {
    camera.getAudioTracks().forEach((t) => finalOut.addTrack(t));
  }

  return {
    stream: finalOut,
    stop() {
      running = false;
      if (timer) window.clearInterval(timer);
      finalOut.getTracks().forEach((t) => t.stop());
    },
  };
}
