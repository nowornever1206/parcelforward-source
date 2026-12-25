import { writeFileSync } from "node:fs";
import QRCode from "qrcode";

// Builds the luma (brightness) plane of one frame showing a QR code, or an empty white frame.
function lumaFrame(text: string | null, width: number, height: number): Buffer {
  const y = Buffer.alloc(width * height, 235); // white
  if (text === null) return y;
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const quiet = 4;
  const cells = modules.size + quiet * 2;
  const px = Math.floor((Math.min(width, height) * 0.85) / cells);
  const offX = Math.floor((width - cells * px) / 2);
  const offY = Math.floor((height - cells * px) / 2);
  for (let r = 0; r < modules.size; r++) {
    for (let c = 0; c < modules.size; c++) {
      if (!modules.get(r, c)) continue;
      for (let dy = 0; dy < px; dy++) {
        const row = offY + (r + quiet) * px + dy;
        y.fill(16, row * width + offX + (c + quiet) * px, row * width + offX + (c + quiet + 1) * px); // black
      }
    }
  }
  return y;
}

// Writes a Y4M video for Chrome's fake camera (--use-file-for-fake-video-capture). Lets the tests
// scan real QR codes without a real camera. Each segment shows one QR (or nothing) for some seconds;
// Chrome plays the file in a loop, so the last segment should be long enough for the test to finish.
export function writeQrSequence(file: string, segments: { text: string | null; seconds: number }[], opts: { width?: number; height?: number; fps?: number } = {}) {
  const { width = 320, height = 240, fps = 2 } = opts;
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
  const cache = new Map<string | null, Buffer>();
  const frames: Buffer[] = [];
  for (const seg of segments) {
    if (!cache.has(seg.text)) cache.set(seg.text, Buffer.concat([Buffer.from("FRAME\n"), lumaFrame(seg.text, width, height), chroma, chroma]));
    for (let i = 0; i < Math.round(seg.seconds * fps); i++) frames.push(cache.get(seg.text)!);
  }
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`), ...frames]));
}

// One QR code, shown for a few seconds (and looped).
export function writeQrVideo(text: string, file: string, width = 640, height = 480, frames = 10) {
  writeQrSequence(file, [{ text, seconds: frames / 10 }], { width, height, fps: 10 });
}
