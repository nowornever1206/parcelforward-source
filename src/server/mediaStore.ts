import { createReadStream, createWriteStream, mkdirSync, statSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { ServiceError } from "./audit";

// Photos and videos live on the local disk outside the public folder. They are only served through
// /api/media after a permission check. (Later: private Cloudflare R2 bucket, N-08.)

export function mediaRoot(): string {
  if (process.env.VERCEL === "1" && !blobMode() && process.env.ALLOW_EPHEMERAL_STORAGE !== "1") {
    throw new Error("Production Vercel deployment requires BLOB_READ_WRITE_TOKEN for durable media storage.");
  }
  return resolve(/*turbopackIgnore: true*/ process.env.MEDIA_DIR ?? ".data/media");
}

const ALLOWED: Record<string, { kind: "photo" | "video"; ext: string }> = {
  "image/jpeg": { kind: "photo", ext: "jpg" },
  "image/png": { kind: "photo", ext: "png" },
  "image/webp": { kind: "photo", ext: "webp" },
  "image/heic": { kind: "photo", ext: "heic" },
  "image/heif": { kind: "photo", ext: "heif" },
  "video/webm": { kind: "video", ext: "webm" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/quicktime": { kind: "video", ext: "mov" },
};

export function mediaType(mime: string) {
  return ALLOWED[mime.split(";")[0].trim().toLowerCase()] ?? null;
}

export function mediaPath(orderCode: string, id: string, ext: string): string {
  if (!/^[A-Z2-9-]+$/.test(orderCode) || !/^[a-z0-9-]+$/.test(id) || !/^[a-z0-9]+$/.test(ext)) throw new ServiceError("Mã tệp hoặc nơi lưu không hợp lệ."); // bad input, not a server fault
  return join(/*turbopackIgnore: true*/ mediaRoot(), orderCode, `${id}.${ext}`);
}

// Consolidation media: owner "order:XXXX-XXXX-X", "box:01-7KQ2M9XA", or "bag:BG-01-XXXXXX".
export function cMediaKey(owner: string, id: string, ext: string): string {
  const folder = `c-${owner.replace(":", "-")}`;
  if (!/^c-(order|box|bag)-[A-Z0-9-]+$/.test(folder) || !/^[a-z0-9-]+$/.test(id) || !/^[a-z0-9]+$/.test(ext)) throw new ServiceError("Mã tệp hoặc nơi lưu không hợp lệ."); // bad input, not a server fault
  return `${folder}/${id}.${ext}`;
}
// Opaque Blob key used for partner uploads so internal box codes & agency prefixes are NEVER leaked in Blob pathnames/tokens.
export function cOpaqueBlobKey(id: string, ext: string): string {
  if (!/^[a-z0-9-]+$/.test(id) || !/^[a-z0-9]+$/.test(ext)) throw new ServiceError("Mã tệp hoặc nơi lưu không hợp lệ."); // bad input, not a server fault
  return `c-blob/${id}.${ext}`;
}
export function cMediaPath(owner: string, id: string, ext: string): string {
  return join(/*turbopackIgnore: true*/ mediaRoot(), ...cMediaKey(owner, id, ext).split("/"));
}

// Serverless hosting (Vercel) has no lasting disk: with BLOB_READ_WRITE_TOKEN set, consolidation media live
// in a PRIVATE Vercel Blob store under the same key. Phones upload straight to it with a short-lived token
// limited to that one key, type and size (the 4.5 MB request limit of functions does not fit videos), and
// files are still only served through /api/c-media after the permission check.
export function blobMode(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export async function removeCMedia(owner: string, id: string, ext: string): Promise<void> {
  if (blobMode()) {
    const { del } = await import("@vercel/blob");
    await Promise.all([
      del(cMediaKey(owner, id, ext)).catch(() => undefined),
      del(cOpaqueBlobKey(id, ext)).catch(() => undefined),
    ]);
  } else removeFile(cMediaPath(owner, id, ext));
}

export class TooLargeError extends Error {}

export async function saveStream(body: WebReadableStream<Uint8Array>, path: string, maxBytes: number): Promise<number> {
  mkdirSync(join(path, ".."), { recursive: true });
  let size = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) cb(new TooLargeError("too large"));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body), limiter, createWriteStream(path));
  } catch (err) {
    try { unlinkSync(path); } catch { /* nothing written */ }
    throw err;
  }
  return size;
}

export function removeFile(path: string) {
  try { unlinkSync(path); } catch { /* already gone */ }
}

export function fileSize(path: string): number | null {
  try { return statSync(path).size; } catch { return null; }
}

export function readRange(path: string, start?: number, end?: number) {
  return Readable.toWeb(createReadStream(path, start === undefined ? undefined : { start, end })) as ReadableStream;
}
