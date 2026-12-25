import { logError } from "@/server/log";
import { NextResponse, type NextRequest } from "next/server";
import { ServiceError } from "@/server/audit";
import { asActor, getDb } from "@/server/db";
import { fileSize, mediaPath, mediaType, readRange } from "@/server/mediaStore";
import { getMedia, logView } from "@/server/orders";
import { requireLegacyWarehouseAction } from "@/server/session";

// Serves a photo or video to signed-in legacy warehouse staff or owner only.
// Every view is written to the audit log (N-03 d). Supports Range requests so videos can be seeked.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireLegacyWarehouseAction();
    const { id } = await params;
    const db = asActor(await getDb(), user);
    const m = await getMedia(db, id);
    if (!m || m.deleted_at) return NextResponse.json({ error: "Không tìm thấy tệp." }, { status: 404 });
    const type = mediaType(m.mime);
    if (!type) return NextResponse.json({ error: "Không tìm thấy tệp." }, { status: 404 });
    const path = mediaPath(m.order_code, m.id, type.ext);
    const size = fileSize(path);
    if (size === null) return NextResponse.json({ error: "Không tìm thấy tệp." }, { status: 404 });

    const range = request.headers.get("range");
    await logView(db, user, m.order_code, `media:${m.id}`); // every request: a range starting past 0 read the whole file unlogged (red team 17/12/2026)

    const headers: Record<string, string> = {
      "Content-Type": m.mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    };
    const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    if (match) {
      const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start >= size || start > end) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      return new NextResponse(readRange(path, start, end), {
        status: 206,
        headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
      });
    }
    return new NextResponse(readRange(path), { status: 200, headers: { ...headers, "Content-Length": String(size) } });
  } catch (err) {
    if (err instanceof ServiceError) return NextResponse.json({ error: err.message }, { status: err.code === "auth" ? 401 : 403 });
    logError("api/media/[id]", err);
    return NextResponse.json({ error: "Không đọc được tệp." }, { status: 500 });
  }
}
