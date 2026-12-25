import { logError } from "@/server/log";
import { randomUUID } from "node:crypto";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { NextResponse, type NextRequest } from "next/server";
import { ServiceError } from "@/server/audit";
import { getDb, getSettings, num } from "@/server/db";
import { TooLargeError, mediaPath, mediaType, removeFile, saveStream } from "@/server/mediaStore";
import { recordMedia } from "@/server/orders";
import { requireLegacyWarehouseAction } from "@/server/session";

// Upload a photo or video for an order. The body is the raw file, streamed to disk (no size held in memory).
export async function POST(request: NextRequest) {
  let path: string | null = null;
  try {
    const user = await requireLegacyWarehouseAction();
    const params = request.nextUrl.searchParams;
    const code = (params.get("order") ?? "").toUpperCase();
    const step = params.get("step") ?? "other";
    const type = mediaType(request.headers.get("content-type") ?? "");
    if (!type) throw new ServiceError("Định dạng tệp không được hỗ trợ (chỉ ảnh JPG, PNG, WEBP, HEIC hoặc video WEBM, MP4, MOV).");
    if (!request.body) throw new ServiceError("Tệp trống.");
    const db = await getDb();
    const maxBytes = num(await getSettings(db), "max_upload_mb") * 1024 * 1024;
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > maxBytes) throw new ServiceError(`Tệp quá lớn. Tối đa ${num(await getSettings(db), "max_upload_mb")} MB.`);

    const id = randomUUID();
    path = mediaPath(code, id, type.ext);
    const size = await saveStream(request.body as unknown as WebReadableStream<Uint8Array>, path, maxBytes);
    if (size === 0) throw new ServiceError("Tệp trống.");
    const fileName = (() => { try { return decodeURIComponent(request.headers.get("x-file-name") ?? ""); } catch { return ""; } })() || `${type.kind}.${type.ext}`; // a broken %-escape is not a server error
    await recordMedia(db, user, { id, code, kind: type.kind, step, fileName, mime: request.headers.get("content-type")!.split(";")[0], sizeBytes: size });
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    if (path) removeFile(path);
    if (err instanceof TooLargeError) return NextResponse.json({ ok: false, error: "Tệp quá lớn so với giới hạn." }, { status: 413 });
    if (err instanceof ServiceError) {
      const status = err.code === "auth" ? 401 : err.code === "forbidden" ? 403 : 400;
      return NextResponse.json({ ok: false, error: err.message }, { status });
    }
    logError("api/media", err);
    return NextResponse.json({ ok: false, error: "Tải lên thất bại. Thử lại." }, { status: 500 });
  }
}
