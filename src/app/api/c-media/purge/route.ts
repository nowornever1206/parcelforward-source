import { logError } from "@/server/log";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ServiceError, type Actor } from "@/server/audit";
import { compactEmbedded, housekeeping, purgeMedia } from "@/server/c/retention";
import { getDb } from "@/server/db";
import { currentUser } from "@/server/session";

// Nightly media retention run (H2.2 / B11). PGlite allows only one process on the data folder, so the
// purge runs inside the app server: a cron job calls this route, e.g.
//   curl -fsS -X POST -H "Authorization: Bearer $MEDIA_PURGE_SECRET" http://127.0.0.1:3000/api/c-media/purge
// Allowed: a logged-in system owner (admin), or the bearer secret from MEDIA_PURGE_SECRET (if set).
function bearerOk(request: NextRequest): boolean {
  const secret = process.env.MEDIA_PURGE_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || secret.length < 16 || !header.startsWith("Bearer ")) return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(header.slice(7)), h(secret));
}

export async function POST(request: NextRequest) {
  try {
    let actor: Actor | null = bearerOk(request) ? { type: "system" } : await currentUser();
    if (!actor) throw new ServiceError("Phiên đăng nhập đã hết hạn.", "auth");
    if (actor.type === "staff" && actor.role !== "admin") actor = null;
    if (!actor) throw new ServiceError("Bạn không có quyền làm thao tác này.", "forbidden");
    const db = await getDb();
    // Same nightly run: photo retention, then clearing rows that only ever grew (sessions, press ids, ...).
    const media = await purgeMedia(db, actor);
    const rows = await housekeeping(db, actor);
    return NextResponse.json({ ...media, housekeeping: rows, compacted: await compactEmbedded(db) });
  } catch (err) {
    if (err instanceof ServiceError) return NextResponse.json({ error: err.message }, { status: err.code === "auth" ? 401 : 403 });
    logError("api/c-media/purge", err);
    return NextResponse.json({ error: "Không chạy được dọn tệp." }, { status: 500 });
  }
}
