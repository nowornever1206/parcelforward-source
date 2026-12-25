// Evidence video quality presets.
// - "smart": Gói 2 Smart Warehouse compression (480p · 12fps active / 2fps idle VFR · Δ=0 static clamping · 320 kbps · mic off)
//            -> cuts 30s packing clips from ~5.1 MB down to ~450–650 KB (~85–88% storage reduction)!
// - "480p":  Standard low-bandwidth mode (854x480 · 15fps · 600 kbps · mic off).
// - "720p":  High-detail mode (1280x720 · 25fps · 1.5 Mbps · mic on).
export type VideoQuality = "smart" | "480p" | "720p";

export const VIDEO_QUALITY_KEY = "pf.videoQuality";
export const DEFAULT_WAREHOUSE_QUALITY: VideoQuality = "smart";

export type QualityPreset = {
  width: number;
  height: number;
  bps: number;
  fps: number;
  idleFps: number;
  audio: boolean;
  smartClamp: boolean;
};

const PRESETS: Record<VideoQuality, QualityPreset> = {
  smart: { width: 854, height: 480, bps: 320_000, fps: 12, idleFps: 2, audio: false, smartClamp: true },
  "480p": { width: 854, height: 480, bps: 600_000, fps: 15, idleFps: 4, audio: false, smartClamp: true },
  "720p": { width: 1280, height: 720, bps: 1_500_000, fps: 25, idleFps: 25, audio: true, smartClamp: false },
};

// Largest file an in-app recording of `seconds` can make at the highest preset (720p video + audio), plus 25%.
// Uploads of videos above it are refused (server) and gallery videos above it are not sent (client): a phone's
// own 1080p clip is ~10x bigger per second than the in-app recording and filled most of the disk in the 30-day
// simulation (audit 21/11/2026).
export const MAX_VIDEO_BPS = PRESETS["720p"].bps + 64_000;
export function videoCapBytes(seconds: number): number {
  return Math.ceil(Math.max(1, seconds) * (MAX_VIDEO_BPS / 8) * 1.25);
}

export function qualityPreset(q: VideoQuality): QualityPreset {
  return PRESETS[q];
}

export function parseVideoQuality(v: string | null | undefined): VideoQuality {
  if (v === "smart") return "smart";
  if (v === "480p") return "480p";
  return "720p";
}

export function parseStoredVideoQuality(v: string | null | undefined): VideoQuality {
  if (v === "720p" || v === "480p" || v === "smart") return v;
  return DEFAULT_WAREHOUSE_QUALITY;
}

export function videoConstraints(q: VideoQuality): MediaTrackConstraints {
  const p = PRESETS[q];
  return {
    width: { ideal: p.width },
    height: { ideal: p.height },
    frameRate: { ideal: p.fps, max: p.fps },
  };
}

export function recorderOptions(q: VideoQuality, mimeType: string): MediaRecorderOptions {
  const p = PRESETS[q];
  const opts: MediaRecorderOptions = { videoBitsPerSecond: p.bps };
  if (p.audio) opts.audioBitsPerSecond = 64_000;
  if (mimeType) opts.mimeType = mimeType;
  return opts;
}
