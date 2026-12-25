// Safe audio + haptic feedback for handheld / phone barcode scanning.
// Wrapped in try/catch so headless browsers, jsdom, and devices without AudioContext never throw.

export function playScanFeedback(kind: "ok" | "error"): void {
  if (typeof window === "undefined") return;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(kind === "ok" ? 35 : [60, 40, 60]);
    }
  } catch {
    // ignore unsupported vibration API
  }
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === "ok" ? "sine" : "triangle";
    osc.frequency.value = kind === "ok" ? 880 : 220;
    const dur = kind === "ok" ? 0.07 : 0.14;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
    osc.onended = () => {
      ctx.close().catch(() => {});
    };
  } catch {
    // ignore audio policy / headless restrictions
  }
}
