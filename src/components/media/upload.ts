// Uploads one photo or video to an order with progress. Resolves with the server's answer; never throws.
export function uploadMedia(
  orderCode: string,
  step: "receive" | "inspect" | "pack" | "other",
  blob: Blob,
  name: string,
  onProgress: (percent: number) => void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/media?order=${encodeURIComponent(orderCode)}&step=${step}`);
    xhr.setRequestHeader("content-type", blob.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(name));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve({ ok: true });
        return;
      }
      let error = "Tải lên thất bại.";
      try { error = JSON.parse(xhr.responseText).error ?? error; } catch { /* not JSON */ }
      resolve({ ok: false, error });
    };
    xhr.onerror = () => resolve({ ok: false, error: "Mất kết nối. Bấm Thử lại khi có mạng." });
    xhr.send(blob);
  });
}

// Smart codec preference (Gói 2):
//  - Safari / iPhone / iPad: prefer HEVC (hvc1) -> H.264 MP4 -> MP4 (native hardware encode, 40% smaller than baseline).
//  - Chrome / Android / Edge / Firefox: prefer VP9 (35-45% smaller than H.264) -> VP8 -> MP4, omitting opus when mic is off.
export function pickVideoType(withAudio = false): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = isSafariEngine()
    ? [
        withAudio ? "video/mp4;codecs=hvc1,mp4a.40.2" : "video/mp4;codecs=hvc1",
        withAudio ? "video/mp4;codecs=avc1.42E01E,mp4a.40.2" : "video/mp4;codecs=avc1.42E01E",
        "video/mp4",
        "video/webm",
      ]
    : [
        withAudio ? "video/webm;codecs=vp9,opus" : "video/webm;codecs=vp9",
        withAudio ? "video/webm;codecs=vp8,opus" : "video/webm;codecs=vp8",
        "video/mp4",
        "video/webm",
      ];
  for (const t of candidates) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

export function videoFileName(orderCode: string, blob: Blob): string {
  const ext = blob.type.includes("mp4") ? "mp4" : "webm";
  return `${orderCode}-dong-goi-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${ext}`;
}

export type Uploaded =
  | { ok: true; id: string }
  | { ok: false; error: string; status?: number; transient: boolean };

function isTransientStatus(status: number): boolean {
  // Never discard queued evidence on expired auth (401), timeout (408), rate limit (429), or 5xx server hiccups.
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

// Upload to a consolidation media endpoint; resolves with the stored id. Never throws.
// Asks the server first: on Vercel it hands out a one-file token and the phone uploads straight to the
// private Blob store, then confirms; otherwise the file body is posted to the server (local disk).
export async function uploadFile(
  url: string,
  blob: Blob,
  name: string,
  onProgress: (percent: number) => void,
  clientAt?: string,
): Promise<Uploaded> {
  const mime = (blob.type || "application/octet-stream").split(";")[0];
  const base: Record<string, string> = {
    "content-type": mime,
    "x-file-name": encodeURIComponent(name),
    ...(clientAt ? { "x-client-at": clientAt } : {}),
  };
  const ask = async (extra: Record<string, string>) => {
    try {
      const r = await fetch(url, { method: "POST", headers: { ...base, ...extra } });
      let data: { ok?: boolean; mode?: string; id?: string; pathname?: string; clientToken?: string; error?: string } = {};
      try {
        data = (await r.json()) as typeof data;
      } catch {
        /* non-JSON proxy error */
      }
      return { status: r.status, ...data };
    } catch {
      return { status: 0, ok: false, error: "Mất kết nối. Thử lại khi có mạng." };
    }
  };
  const prep = await ask({ "x-upload-step": "prepare", "x-file-size": String(blob.size) });
  if (!prep.ok) {
    return { ok: false, error: prep.error ?? "Tải lên thất bại.", status: prep.status, transient: isTransientStatus(prep.status) };
  }
  if (prep.mode !== "blob") return uploadViaServer(url, blob, name, onProgress, clientAt);
  try {
    const { put } = await import("@vercel/blob/client");
    await put(prep.pathname!, blob, {
      access: "private",
      token: prep.clientToken!,
      contentType: mime,
      multipart: blob.size > 8 * 1024 * 1024,
      ...(isSafariEngine() ? {} : { onUploadProgress: (e: { percentage: number }) => onProgress(Math.min(99, Math.round(e.percentage))) }),
    });
  } catch {
    return { ok: false, error: "Tải lên kho tệp thất bại. Thử lại.", status: 0, transient: true };
  }
  const done = await ask({ "x-upload-step": "finish", "x-media-id": prep.id! });
  if (!done.ok || !done.id) {
    // Blob eventual consistency ("Chưa thấy tệp trong kho") or network/server hiccups are transient!
    const blobMissing = Boolean(done.error && /Chưa thấy tệp trong kho/i.test(done.error));
    return {
      ok: false,
      error: done.error ?? "Tải lên thất bại.",
      status: done.status,
      transient: blobMissing || isTransientStatus(done.status),
    };
  }
  onProgress(100);
  return { ok: true, id: done.id };
}

function uploadViaServer(
  url: string,
  blob: Blob,
  name: string,
  onProgress: (percent: number) => void,
  clientAt?: string,
): Promise<Uploaded> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("content-type", blob.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(name));
    if (clientAt) xhr.setRequestHeader("x-client-at", clientAt);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let body: { id?: string; error?: string } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.id) {
        onProgress(100);
        resolve({ ok: true, id: body.id });
      } else {
        resolve({
          ok: false,
          error: body.error ?? "Tải lên thất bại.",
          status: xhr.status,
          transient: isTransientStatus(xhr.status),
        });
      }
    };
    xhr.onerror = () => resolve({ ok: false, error: "Mất kết nối. Thử lại khi có mạng.", status: 0, transient: true });
    xhr.send(blob);
  });
}

// Safari's engine: Safari on a Mac, and EVERY browser on iPhone/iPad (Chrome "CriOS", Firefox "FxiOS" and
// Edge "EdgiOS" there are Safari underneath). iPadOS may present itself as a Mac with touch.
export function isSafariEngine(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent, touchPoints: number = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints ?? 0): boolean {
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  if (/Macintosh/.test(ua) && touchPoints > 1) return true; // iPadOS "desktop" mode
  return /AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg|OPR|Android/.test(ua);
}
