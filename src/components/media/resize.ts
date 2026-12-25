// Photos are shrunk on the phone before upload: long edge at most 1600 px, JPEG ~0.8. A 12 MP phone
// photo (4-6 MB) becomes ~200-400 KB, which matters on 4G uplinks in the warehouse.
export const MAX_PHOTO_EDGE = 1600;
export const PHOTO_QUALITY = 0.8;

export function resizeDims(width: number, height: number, max = MAX_PHOTO_EDGE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width, height };
  const k = max / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Resizes an image file in the browser. Falls back to the original file if it can't be decoded
 * (unknown format, old browser) or the result would not be smaller. Never throws. */
export async function resizePhoto(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif" || typeof createImageBitmap === "undefined") return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const { width, height } = resizeDims(bmp.width, bmp.height);
    const shrunk = width !== bmp.width;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) { bmp.close(); return file; }
    ctx.drawImage(bmp, 0, 0, width, height);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", PHOTO_QUALITY));
    if (!blob || (!shrunk && blob.size >= file.size)) return file;
    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  }
}
