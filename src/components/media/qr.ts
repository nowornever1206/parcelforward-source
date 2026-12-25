type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

// Reads a QR code from the current video frame. Uses the browser's BarcodeDetector when it exists
// (Android Chrome, macOS) and jsQR everywhere else (iPhone / iPad Safari, Windows).
export function createQrReader() {
  const Native = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  const detector = Native ? new Native({ formats: ["qr_code"] }) : null;
  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;

  return async function read(video: HTMLVideoElement): Promise<string | null> {
    if (!video.videoWidth) return null;
    if (detector) {
      const found = await detector.detect(video).catch(() => []);
      if (found[0]?.rawValue) return found[0].rawValue;
    }
    if (!canvas) return null;
    const scale = Math.min(1, 640 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // Unit 04: jsQR (~130 kB) is fetched only on browsers without BarcodeDetector, on the first frame it reads.
    const { default: jsQR } = await import("jsqr");
    return jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
  };
}
