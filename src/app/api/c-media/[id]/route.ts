import { logError } from "@/server/log";
import { NextResponse, type NextRequest } from "next/server";
import { ServiceError, audit } from "@/server/audit";
import { mediaForViewer } from "@/server/c/media";
import { getDb } from "@/server/db";
import { blobMode, cMediaKey, cMediaPath, cOpaqueBlobKey, fileSize, mediaType, readRange } from "@/server/mediaStore";
import { currentUser } from "@/server/session";

// Serves a consolidation photo/video after the scope check in mediaForViewer. Views are logged.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await currentUser();
    if (!user) throw new ServiceError("Phiên đăng nhập đã hết hạn.", "auth");
    const { id } = await params;
    const db = await getDb();
    const m = await mediaForViewer(db, user, id);
    const type = mediaType(m.mime);
    if (!type) throw new ServiceError("Không tìm thấy tệp.", "not_found");
    const range = request.headers.get("range");
    const headers: Record<string, string> = { "Content-Type": m.mime, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

    if (blobMode()) {
      // Private store: read it here with the server token and pass the bytes (and byte ranges, for video seeking) on.
      const { get } = await import("@vercel/blob");
      let r = await get(cMediaKey(m.owner, m.id, type.ext), { access: "private", useCache: false, headers: range ? { range } : undefined }).catch(() => null);
      if (!r || r.statusCode !== 200) {
        r = await get(cOpaqueBlobKey(m.id, type.ext), { access: "private", useCache: false, headers: range ? { range } : undefined }).catch(() => null);
      }
      if (!r || r.statusCode !== 200) throw new ServiceError("Không tìm thấy tệp.", "not_found");
      await audit(db, user, "c.media.viewed", m.owner.split(":")[1] ?? null, "success", { media: m.id, ...(range ? { range: range.slice(0, 40) } : {}) }); // every request: "bytes=1-" or "bytes=-N" read the whole file unlogged (red team 17/12/2026)
      const cr = r.headers.get("content-range");
      const len = r.headers.get("content-length");
      return new NextResponse(r.stream, { status: cr ? 206 : 200, headers: { ...headers, ...(cr ? { "Content-Range": cr } : {}), ...(len ? { "Content-Length": len } : {}) } });
    }

    const path = cMediaPath(m.owner, m.id, type.ext);
    const size = fileSize(path);
    if (size === null) throw new ServiceError("Không tìm thấy tệp.", "not_found");
    await audit(db, user, "c.media.viewed", m.owner.split(":")[1] ?? null, "success", { media: m.id, ...(range ? { range: range.slice(0, 40) } : {}) }); // every request: "bytes=1-" or "bytes=-N" read the whole file unlogged (red team 17/12/2026)
    const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    if (match) {
      const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start >= size || start > end) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      return new NextResponse(readRange(path, start, end), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
    }
    return new NextResponse(readRange(path), { status: 200, headers: { ...headers, "Content-Length": String(size) } });
  } catch (err) {
    if (err instanceof ServiceError) return NextResponse.json({ error: err.message }, { status: err.code === "auth" ? 401 : 404 });
    logError("api/c-media/[id]", err);
    return NextResponse.json({ error: "Không đọc được tệp." }, { status: 500 });
  }
}
